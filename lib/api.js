/**
 * HeyRanks API router. Both entry points call handleApi():
 *   Cloudflare: _worker.js     Vercel: api/index.js     Local: scripts/dev.mjs
 *
 * Public
 *   POST /api/scan                    free scan (rate limited per IP)
 *   POST /api/lead                    {email, scan_id}  emails the free check and starts the follow-up series
 *   GET|POST /api/lead/unsubscribe?id= confirm page / stop the follow-up series
 *   GET  /api/stats                   live counters for the landing page (demo accounts excluded)
 *   GET  /api/config                  payment links for the upgrade buttons
 *   POST /api/track                   anonymous page-visit counter
 *   POST /api/partners                white-label / business proposal request (emails the team)
 *   POST /api/tools/llms-txt          {url} free llms.txt generator: a draft from the site's own pages (lib/llmstxt.js)
 * Auth
 *   POST /api/auth/signup             {name,email,password,phone?,website?,company?,keywords?} emails a code; again with {code}: creates the account
 *   POST /api/auth/login              {email,password}
 *   POST /api/auth/logout
 *   GET  /api/auth/session            who is logged in, for the menu on public pages: {user:null} for visitors, never a 401
 *   POST /api/auth/magic              {email}           emails a login link
 *   POST /api/auth/magic/verify       {token}
 *   POST /api/auth/forgot             {email}           emails a reset link
 *   POST /api/auth/reset              {token,password}
 *   GET  /api/auth/google             "Continue with Google": redirects to Google (?next= &website= &plan=)
 *   GET  /api/auth/google/callback    Google sends the visitor back here; logs in or creates the account
 * Signed-in user
 *   GET|PATCH|DELETE /api/me          profile / delete account
 *   POST /api/me/password             {current?,password}
 *   GET|PUT /api/me/brand            white-label partners: {name,logo} for their PDF reports (an admin switches it on)
 *   GET|POST /api/sites               list / add
 *   GET|PATCH|DELETE /api/sites/:id   detail (latest scan + fixes) / keywords+pause / remove
 *   POST /api/sites/:id/scan          rescan now
 *   GET|POST /api/sites/:id/audits    list / start a full-site audit (paid plans)
 *   GET  /api/scan/report?id=         the free check's final report (PDF)
 *   GET  /api/audits/:id/pdf          the full audit's final report (PDF)
 *   GET  /api/audits/:id              audit progress, or the full report when complete
 *   POST /api/audits/:id/cancel
 *   POST /api/audits/:id/continue     machine: next run of a long audit (header X-Audit-Token, HMAC-signed)
 *   PATCH /api/sites/:id/findings     {fingerprint,status}  mark a finding done / ignored / open
 *   POST /api/sites/:id/recheck       {fingerprint}         re-measure one finding now
 *   GET|POST /api/sites/:id/competitors, DELETE /api/sites/:id/competitors/:cid
 *   GET  /api/sites/:id/reports?type=weekly|monthly|quarterly|half_yearly|yearly
 *   GET  /api/sites/:id/pdf           the report as a PDF (latest full audit, or homepage scan)
 *   GET  /api/sites/:id/journey       dashboard: plan day, rings, checkpoints, next fixes, work log (lib/journey.js)
 *   GET  /api/reports/:id             one period report with its issues
 * Free check
 *   POST /api/scan/start              {url} -> {scan_id}: reads the homepage only, so the AI check can start at once
 *   POST /api/scan                    {url, scan_id?} the 60+ check homepage scan
 * Admin
 *   GET  /api/admin/overview?days=30  users, revenue, reports, visits + daily series
 *   GET  /api/admin/analytics/sessions?days=30 every visit, for the CSV export
 *   GET  /api/admin/analytics?days=30 visitors: traffic, pages, referrers, devices, locations, sessions, funnel
 *   GET  /api/admin/users?q=          user list
 *   PATCH /api/admin/users/:id        {plan,status,is_test,agency,site_limit,payment:{amount,currency}}
 *   GET|POST /api/admin/team, POST /api/admin/team/ceo, POST /api/admin/team/:id   the CEO and the admins (lib/team.js)
 *   GET  /api/admin/partners          white-label / business requests
 *   PATCH /api/admin/partners/:id     {status, admin_note}
 *   GET|POST /api/admin/referrals     referral partners with their sales and earnings; add one (PATCH /:code {active, paid})
 * Payments (Cashfree in rupees; Dodo Payments in dollars outside India, once configured)
 *   POST /api/checkout                {plan, agreed?}  -> Cashfree order + payment_session_id for the JS SDK, or Dodo's checkout_url
 *   GET  /api/checkout/:orderId       settles the order (asks the provider) and returns its status
 *   POST /api/webhook/dodo            Dodo webhook (signature verified, then re-checked via the API)
 *   POST /api/webhook/cashfree        Cashfree webhook (signature verified, then re-checked via the API)
 * Machines
 *   POST /api/webhook                 Stripe / Razorpay / Lemon Squeezy (signature verified)
 *   POST /api/weekly                  manual daily job (header X-Admin-Secret)
 *   GET  /api/cron                    Vercel Cron (header Authorization: Bearer $CRON_SECRET)
 */
import { createHash } from "node:crypto";
import { HttpError, json, readJson, assertSameOrigin, clientIp, siteOrigin, isEmail, getCookie, isHttps } from "./http.js";
import { ensureSchema } from "./schema.js";
import { rebuildAllReports, presentReport, periodLabel, PERIOD_TYPES } from "./reports.js";
import {
  getUser, requireUser, requireAdmin, isAdmin, isCeo, createSignupCode, checkSignupCode, needsRehash, createSession, destroySession, hashPassword, verifyPassword,
  checkPasswordRules, createAuthToken, consumeAuthToken, rateLimit, sha256, randomToken,
} from "./auth.js";
import {
  auditFinished, runScan, FOCUS_AREAS, compareFacts, saveScan, normalize, codeSnippet, sendEmail, simpleEmail, welcomeEmail, escHtml,
  PLANS, PRICE_CURRENCY, effectivePlan, runDaily, notifyPlanActivated, generateAiSummary,
  enrollLead, unsubscribeLead, freeCheckEmail, followUpFields, footprintSummary, certificateLog, whatsappE164,
} from "./core.js";
import { activatePlan, revokePlan, paidSites, planLimits, CASHFREE_CURRENCY, COUPON_CONFIG, publicOffer, chargeCurrency, planPrice, dfyPrice, DFY_PLAN, DFY_LABEL, PRICE_DISPLAY } from "./plans.js";
import { startAudit, runAudit, cancelAudit, auditIsStale, auditData, recheckFinding, continuationToken, requestContinuation, canContinue, PAGE_LIMIT } from "./audit.js";
import { reportFindings, freeReportInput, scanReportInput, auditReportInput, reportPdf, reportFilename, reportAttachment, agencyBrand } from "./finalreport.js";
import { presentFinding, CATEGORIES, CHECKS, SEVERITY_RANK } from "./catalog.js";
import { organizationalDomain } from "./domain.js";
import { fetchPageRecord } from "./crawler.js";
import { fetchPublic } from "./net.js";
import { GSC_SCOPE, GSC_CACHE_MS, sealToken, openToken, findProperty, fetchPerformance } from "./gsc.js";
import { rankings } from "./rankings.js";
import { unreachableMessage } from "./scan.js";
import { ownData } from "./own.js";
import { TEAM_ROUTES, logAdmin } from "./team.js";
import { REFERRAL_ROUTES, referralFor } from "./referrals.js";
import { recentChecks } from "./recent.js";
import { REPEAT_DAYS, bareDomain, siteNames, noLimits, unmetered, siteLimit, accountLimit } from "./limits.js";
import { MARKETS, AI_PROVIDERS, dfsConfigured } from "./providers.js";
import { gbpConfigured, isPlaceId } from "./gbp.js";
import { hideAi, publicEngine, publicLabel, publicText } from "./ai-names.js";
import { claudeModel, cleanKeyword, aiRecommendationCheck, askEngines, CHECK_VERSION, Budget, envNumber, cleanApiKey, apiKeyHint } from "./ai.js";
import { simulateRank, SIM_RIVALS, SIM_VERSION } from "./simulate.js";
import { isBot, recordEngagement, recordVisit, visitorAnalytics, exportSessions } from "./analytics.js";
import { loadJourney, freeFixes, weeklyStatus } from "./journey.js";
import { draftLlmsTxt, DraftError } from "./llmstxt.js";
import {
  cashfreeConfigured, cashfreeMode, cashfreePhone, createOrder, verifyWebhook, settleCashfreeOrder,
} from "./cashfree.js";
import { dodoConfigured, dodoMode, createCheckout, verifyDodoWebhook, settleDodoOrder, handleDodoEvent } from "./dodo.js";

const DAY = 864e5;
const nowIso = () => new Date().toISOString();
const str = (v, max) => String(v ?? "").trim().slice(0, max);
// A NULL column (or the text "null") gives the fallback, not null: callers do .join() / .map() on the result.
const parseJson = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

// ─── router ───────────────────────────────────────────────────────────────────

const ROUTES = [
  ["POST",   /^scan\/start$/,              publicScanStart],
  ["POST",   /^scan$/,                     publicScan,       { db: false }],
  ["POST",   /^scan\/ai$/,                 publicAiCheck],
  ["POST",   /^scan\/compare$/,            publicCompare],
  ["POST",   /^scan\/simulate$/,           publicSimulate],
  ["POST",   /^scan\/feature$/,            publicFeatureRequest],
  ["GET",    /^featured$/,                 publicFeatured],
  ["POST",   /^scan\/certs$/,              publicCertLog],
  ["POST",   /^lead$/,                     emailFreeCheck],
  ["GET",    /^lead\/unsubscribe$/,        unsubscribePage],
  // Mail apps' one-click unsubscribe posts from their own servers; the unguessable lead id is the authorisation.
  ["POST",   /^lead\/unsubscribe$/,        unsubscribe,      { csrf: false }],
  ["POST",   /^feedback$/,                 publicFeedback],
  ["POST",   /^partners$/,                 partnerRequest],
  ["POST",   /^tools\/llms-txt$/,          llmsTxtTool],
  ["GET",    /^stats$/,                    publicStats],
  ["GET",    /^recent$/,                   publicRecent],
  ["GET",    /^config$/,                   publicConfig,     { db: false }],
  ["POST",   /^track$/,                    trackVisit],
  ["POST",   /^auth\/signup$/,             signup],
  ["POST",   /^auth\/login$/,              login],
  ["POST",   /^auth\/logout$/,             logout],
  ["GET",    /^auth\/session$/,            whoIsLoggedIn],
  ["POST",   /^auth\/magic$/,              sendMagicLink],
  ["POST",   /^auth\/magic\/verify$/,      verifyMagicLink],
  ["GET",    /^auth\/google$/,             googleStart,      { db: false }],
  ["GET",    /^auth\/google\/callback$/,   googleCallback],
  ["POST",   /^auth\/forgot$/,             forgotPassword],
  ["POST",   /^auth\/reset$/,              resetPassword],
  ["GET",    /^me$/,                       getMe],
  ["PATCH",  /^me$/,                       updateMe],
  ["DELETE", /^me$/,                       deleteMe],
  ["POST",   /^me\/password$/,             changePassword],
  ["GET",    /^me\/brand$/,                getBrand],
  ["PUT",    /^me\/brand$/,                saveBrand],
  ["GET",    /^sites$/,                    listSites],
  ["POST",   /^sites$/,                    addSite],
  ["GET",    /^sites\/([\w-]+)$/,          getSite],
  ["PATCH",  /^sites\/([\w-]+)$/,          updateSite],
  ["DELETE", /^sites\/([\w-]+)$/,          deleteSite],
  ["POST",   /^sites\/([\w-]+)\/change$/,  changeSite],
  ["POST",   /^sites\/([\w-]+)\/scan$/,    rescanSite],
  ["GET",    /^sites\/([\w-]+)\/audits$/,  listAudits],
  ["POST",   /^sites\/([\w-]+)\/audits$/,  createAudit],
  ["PATCH",  /^sites\/([\w-]+)\/findings$/, setFindingStatus],
  ["POST",   /^sites\/([\w-]+)\/recheck$/, recheck],
  ["GET",    /^sites\/([\w-]+)\/competitors$/, listCompetitors],
  ["POST",   /^sites\/([\w-]+)\/competitors$/, addCompetitor],
  ["DELETE", /^sites\/([\w-]+)\/competitors\/([\w-]+)$/, removeCompetitor],
  ["GET",    /^audits\/([\w-]+)$/,         getAudit],
  ["GET",    /^audits\/([\w-]+)\/pdf$/,    downloadAuditReport],
  ["GET",    /^scan\/report$/,             downloadFreeReport],
  ["POST",   /^audits\/([\w-]+)\/cancel$/, cancelAuditRoute],
  ["POST",   /^audits\/([\w-]+)\/continue$/, continueAuditRoute, { csrf: false }],
  ["GET",    /^sites\/([\w-]+)\/reports$/, listReports],
  ["GET",    /^sites\/([\w-]+)\/journey$/, getJourney],
  ["GET",    /^sites\/([\w-]+)\/pdf$/,     downloadSiteReport],
  ["GET",    /^sites\/([\w-]+)\/gsc$/,     gscData],
  ["DELETE", /^sites\/([\w-]+)\/gsc$/,     gscDisconnect],
  ["GET",    /^sites\/([\w-]+)\/gsc\/connect$/, gscConnect],
  ["GET",    /^gsc\/callback$/,             gscCallback],
  ["GET",    /^reports\/([\w-]+)$/,        getReport],
  ["GET",    /^admin\/overview$/,          adminOverview],
  ["GET",    /^admin\/analytics$/,         adminAnalytics],
  ["GET",    /^admin\/analytics\/sessions$/, adminSessionsExport],
  ["GET",    /^admin\/users$/,             adminUsers],
  ["PATCH",  /^admin\/users\/([\w-]+)$/,   adminUpdateUser],
  ["GET",    /^admin\/partners$/,          adminPartners],
  ["GET",    /^admin\/featured$/,          adminFeatured],
  ["PATCH",  /^admin\/featured\/([\w.-]+)$/, adminUpdateFeatured],
  ["POST",   /^admin\/featured$/,          adminAddFeatured],
  ...TEAM_ROUTES,
  ...REFERRAL_ROUTES,
  ["PATCH",  /^admin\/partners\/([\w-]+)$/, adminUpdatePartner],
  ["GET",    /^coupon$/,                    validateCoupon],
  ["POST",   /^checkout$/,                 startCheckout],
  ["GET",    /^checkout\/([\w-]+)$/,       checkoutStatus],
  ["GET",    /^admin\/coupons$/,           adminListCoupons],
  ["POST",   /^admin\/coupons$/,           adminCreateCoupon],
  ["DELETE", /^admin\/coupons\/([\w%-]+)$/, adminDeleteCoupon],
  ["POST",   /^webhook\/cashfree$/,        cashfreeWebhook,  { csrf: false }],
  ["POST",   /^webhook\/dodo$/,            dodoWebhook,      { csrf: false }],
  ["POST",   /^webhook$/,                  webhook,          { csrf: false }],
  ["POST",   /^weekly$/,                   manualDaily,      { csrf: false }],
  ["GET",    /^cron$/,                     cron,             { csrf: false }],
];

/**
 * @param route  path after /api/, e.g. "sites/abc/scan"
 * @param opts   { jobOpts } passed to the daily job (time budget, concurrency)
 */
export async function handleApi(request, env, ctx, route, opts = {}) {
  // Keys pasted into Vercel often carry a newline, a space or quotes, which Anthropic answers with 401.
  if (env.ANTHROPIC_API_KEY) env = { ...env, ANTHROPIC_API_KEY: cleanApiKey(env.ANTHROPIC_API_KEY), ANTHROPIC_API_KEY_RAW: env.ANTHROPIC_API_KEY };
  for (const k of ["OPENAI_API_KEY", "GEMINI_API_KEY", "PERPLEXITY_API_KEY"]) if (env[k]) env = { ...env, [k]: cleanApiKey(env[k]) };
  try {
    const path = route.replace(/^\/+|\/+$/g, "");
    const match = ROUTES.map(([m, re, fn, o = {}]) => ({ m, fn, o, p: path.match(re) })).filter(r => r.p);
    if (!match.length) return json({ error: "Not found" }, 404);
    const hit = match.find(r => r.m === request.method);
    if (!hit) return json({ error: "Method not allowed" }, 405);

    if (hit.o.csrf !== false && request.method !== "GET") assertSameOrigin(request);
    const db = env.DB;
    if (hit.o.db !== false) {
      if (!db) return json({ error: "Database not configured." }, 503);
      await ensureSchema(db, rebuildAllReports);
    }
    return await hit.fn({ request, env, ctx, db, params: hit.p.slice(1), url: new URL(request.url), opts });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("[api]", route, err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}

// ─── shared helpers ───────────────────────────────────────────────────────────

// Admins test the product: every paid feature, no site, scan, audit or re-check limits, and fresh AI checks.
const ADMIN_LIMITS = { ...PLANS.agency, label: "Admin (no limits)", sites: 1000, rescansPerDay: 1000 };
/** The plan whose features a user gets: admins get everything a paid plan has. */
const featurePlan = (user, env) => isAdmin(user, env) ? "agency" : effectivePlan(user);
/** rateLimit, except for admins. */
const limitUnlessAdmin = (user, env, ...args) => isAdmin(user, env) ? null : rateLimit(...args);

function presentUser(u, env) {
  const plan = featurePlan(u, env);
  const admin = isAdmin(u, env);
  return {
    id: u.id, email: u.email, name: u.name, company: u.company, whatsapp: u.whatsapp, whatsapp_weekly: !!u.whatsapp_weekly_at,
    plan: u.plan, plan_active: plan, plan_label: admin ? ADMIN_LIMITS.label : PLANS[plan].label, plan_expires_at: u.plan_expires_at,
    limits: admin ? ADMIN_LIMITS : planLimits(u), email_verified: !!u.email_verified_at, has_password: !!u.password_hash,
    is_admin: isAdmin(u, env), created_at: u.created_at,
  };
}

async function ownedSite(db, user, id) {
  const site = await db.prepare("SELECT * FROM sites WHERE id = ? AND user_id = ? AND status != 'removed'").bind(id, user.id).first();
  if (!site) throw new HttpError(404, "Site not found.");
  return site;
}

function parseKeywords(input) {
  const list = Array.isArray(input) ? input : String(input || "").split(",");
  return list.map(k => str(k, 80)).filter(Boolean).slice(0, 5);
}

/** Applies payments made with this email before the account existed (or before it was verified). */
async function claimPayments(db, userId, email) {
  const { results } = await db.prepare(
    "SELECT * FROM payments WHERE email = ? AND user_id IS NULL AND status = 'paid' ORDER BY created_at").bind(email).all();
  for (const p of results) {
    await activatePlan(db, userId, p.plan);
    await db.prepare("UPDATE payments SET user_id = ?, applied_at = ? WHERE id = ?").bind(userId, nowIso(), p.id).run();
  }
}

/** The user proved they own the email (magic link or reset): mark verified and claim payments. */
async function markVerified(db, userId) {
  const u = await db.prepare("SELECT email, email_verified_at FROM users WHERE id = ?").bind(userId).first();
  if (!u) return;
  if (!u.email_verified_at) await db.prepare("UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?").bind(nowIso(), nowIso(), userId).run();
  await claimPayments(db, userId, u.email);
}

async function emailLoginLink(c, user, minutes, title, intro) {
  const token = await createAuthToken(c.db, user.id, "magic", minutes);
  const link = `${siteOrigin(c.request, c.env)}/login?magic=${encodeURIComponent(token)}`;
  await sendEmail(user.email, title, simpleEmail(title, intro, "Log in to HeyRanks →", link), c.env);
}

// ─── public ───────────────────────────────────────────────────────────────────

// Each scan makes a few dozen outside requests (the site's pages, robots.txt and sitemap, DNS-over-HTTPS
// lookups, RDAP, a TLS handshake and PageSpeed), so scans are limited three ways: per visitor (10 an hour),
// site-wide for the free scan (FREE_SCANS_PER_HOUR, default 300), and at most SCAN_SLOTS at once per
// server instance. Extra requests wait up to 30 seconds for a slot, then get a "busy" answer.
// A comparison is 11 scans at once, nearly all of it waiting for other servers, so there's room for two visitors.
const SCAN_SLOTS = 22;
let scansRunning = 0;
async function withScanSlot(fn) {
  const giveUp = Date.now() + 30000;
  while (scansRunning >= SCAN_SLOTS) {
    if (Date.now() > giveUp) throw new HttpError(503, "Scans are very busy right now. Please try again in a minute.");
    await new Promise(r => setTimeout(r, 250));
  }
  scansRunning++;
  try { return await fn(); } finally { scansRunning--; }
}

const freeScanLimits = async (db, request, env) => {
  if (noLimits(await getUser(db, request), env)) return;
  await rateLimit(db, `scan:${clientIp(request)}`, 10, 3600, "You've run a lot of free scans. Please try again in an hour.");
  await rateLimit(db, "scan:all", Number(env.FREE_SCANS_PER_HOUR) || 300, 3600,
    "Free scans are very busy right now. Please try again in a few minutes, or create a free account.");
};
/** A valid email address or WhatsApp number as typed: { email } or { whatsapp }, or null. */
function contactOf(raw) {
  const contact = str(raw, 254), email = contact.toLowerCase();
  if (isEmail(email)) return { email, whatsapp: null };
  const whatsapp = contact.includes("@") ? null : whatsappE164(contact);
  return whatsapp ? { email: null, whatsapp } : null;
}
const BAD_CONTACT = "Please enter a valid email address, or a WhatsApp number with its country code.";

// The free checks this browser left a contact for, so it isn't asked twice about the same website.
const CONTACT_COOKIE = "hr_checked";
const contactScans = request => (getCookie(request, CONTACT_COOKIE) || "").split(".").filter(id => /^[\w-]{8,64}$/.test(id)).slice(0, 10);
const rememberContact = (request, scanId) => `${CONTACT_COOKIE}=${[scanId, ...contactScans(request).filter(id => id !== scanId)].slice(0, 10).join(".")}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;

/**
 * The rules in lib/limits.js for one free check. The first one of a website is open to anyone; another within 7 days asks
 * for an email address or WhatsApp number first, whoever ran the earlier one, unless this browser already left one for it.
 * A free account checking its own website has its monthly number instead. Paid, admin and test accounts aren't limited.
 * Returns { ask: Response } to stop here, or { save, remember, previous }: the columns to save with the scan, whether to
 * set the cookie, and the last score.
 */
async function freeCheckRules(db, request, env, host, typed) {
  const user = await getUser(db, request), names = siteNames(host);
  if (unmetered(user, env)) return { save: { unmetered: 1 } };
  const stop = error => ({ ask: json({ limit: true, site: host, error }, 429) });
  const full = await siteLimit(db, host);
  if (full) return stop(full);
  if (user?.email_verified_at && await db.prepare("SELECT 1 FROM sites WHERE user_id = ? AND status != 'removed' AND hostname IN (?, ?)").bind(user.id, ...names).first()) {
    const used = await accountLimit(db, user);
    return used ? stop(used) : { save: { user_id: user.id } };
  }
  const since = new Date(Date.now() - REPEAT_DAYS * DAY).toISOString();
  const { results: past } = await db.prepare(`SELECT score, created_at FROM free_scans WHERE hostname IN (?, ?) AND created_at > ?
    AND (score IS NOT NULL OR ai IS NOT NULL) ORDER BY created_at DESC LIMIT 50`).bind(...names, since).all();
  if (!past.length) return {};
  const scored = past.find(r => r.score !== null), previous = scored ? { score: scored.score, at: scored.created_at } : null;
  const ids = contactScans(request);
  const known = ids.length ? await db.prepare(`SELECT contact_email AS email, contact_whatsapp AS whatsapp, contact_at AS at FROM free_scans
    WHERE id IN (${ids.map(() => "?").join(", ")}) AND hostname IN (?, ?) AND contact_at IS NOT NULL ORDER BY contact_at DESC LIMIT 1`).bind(...ids, ...names).first() : null;
  const contact = known || (contactOf(typed) && { ...contactOf(typed), at: nowIso() });
  if (contact) return { save: { contact_email: contact.email, contact_whatsapp: contact.whatsapp, contact_at: contact.at }, remember: true, previous };
  return { ask: json({ contact_required: true, site: host, error: typed ? BAD_CONTACT : "This website was already checked in the last 7 days. Please leave an email address or WhatsApp number to check it again." }, 403) };
}
/** cols: what freeCheckRules returned as `save` (column names are ours, never the visitor's). */
const saveWithScan = (db, scanId, cols) => cols && db.prepare(`UPDATE free_scans SET ${Object.keys(cols).map(c => `${c} = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(cols), scanId).run();

const homeContext = pg => ({ title: pg.title || null, description: pg.description || null, h1: (pg.h1 || []).slice(0, 3), text: (pg.text_excerpt || "").slice(0, 600) });

/**
 * First step of the free check (POST {url}): reads only the homepage (a few seconds) and saves the facts the AI
 * check needs, so the page can ask "would AI recommend you?" straight away while the 60+ check scan (which waits
 * for Google's speed test) runs alongside. A site that doesn't exist or is down is reported here, in seconds.
 * Returns { scan_id, site, ai_check }. The visitor then calls /api/scan/ai and /api/scan with this scan_id.
 */
async function publicScanStart({ request, env, db }) {
  const body = await readJson(request);
  let site;
  try { site = normalize(body.url); } catch (e) { throw new HttpError(400, e.message); }
  const host = site.hostname;
  const { ask, save, remember, previous } = await freeCheckRules(db, request, env, host, body.contact);
  if (ask) return ask;
  await freeScanLimits(db, request, env);
  // A site that says "slow down" gets one short, polite wait before we give up (the visitor is waiting too).
  const slowDown = { tries: 1, maxWaitMs: 5000 };
  let home = await fetchPageRecord(`https://${host}/`, { ms: 8000, retries: 0, slowDown });
  if (!home.status) {
    const plain = await fetchPageRecord(`http://${host}/`, { ms: 8000, retries: 0, slowDown });
    home = { ...(plain.status ? plain : home), httpsError: home.error };
  }
  const blocked = home.status === 401 || home.status === 403;
  // A certificate problem is a finding for the full scan, not a reason to stop; anything else unreachable is.
  if (!blocked && (!home.status || home.status >= 400) && home.httpsError !== "tls") throw new HttpError(422, unreachableMessage(host, home));
  const scanId = crypto.randomUUID();
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES (?, ?, NULL, NULL, ?, ?)")
    .bind(scanId, host, JSON.stringify(home.page ? homeContext(home.page) : {}), nowIso()).run();
  await saveWithScan(db, scanId, save);
  return json({ scan_id: scanId, site: host, ai_check: !!env.ANTHROPIC_API_KEY, blocked, ...(previous ? { previous } : {}) }, 200,
    remember ? { "set-cookie": rememberContact(request, scanId) } : {});
}

async function publicScan({ request, env, db }) {
  const body = await readJson(request);
  // Validate first, so a mistyped address doesn't use up one of the visitor's free scans.
  let site;
  try { site = normalize(body.url); } catch (e) { throw new HttpError(400, e.message); }
  // A scan started with /api/scan/start was already counted against the limits; its row is filled in here.
  let started = null;
  if (db && body.scan_id) {
    await ensureSchema(db, rebuildAllReports);
    started = await db.prepare("SELECT id FROM free_scans WHERE id = ? AND hostname = ? AND score IS NULL AND created_at > ?")
      .bind(str(body.scan_id, 64), site.hostname, new Date(Date.now() - DAY / 96).toISOString()).first();
  }
  let rules = {};
  if (db && !started) {
    await ensureSchema(db, rebuildAllReports);
    rules = await freeCheckRules(db, request, env, site.hostname, body.contact);
    if (rules.ask) return rules.ask;
    await freeScanLimits(db, request, env);
  }
  // A short PageSpeed limit keeps the free scan to ~20-30 s; a site Google can't test in time shows speed as "not measured".
  // The footprint ("what anyone can find out") gathers alongside the speed test, so it doesn't make the scan slower.
  const footprint = env.FREE_SCAN_FOOTPRINT !== "0";
  // The areas ticked on the homepage: the first fixes shown come from these. None sent (or none known) means all.
  const focus = Array.isArray(body.focus) ? FOCUS_AREAS.filter(a => body.focus.includes(a)) : [];
  const scan = await withScanSlot(() => runScan(site.hostname, env, { psiMs: envNumber(env.FREE_SCAN_PSI_MS, 20_000), footprint, focus }));
  if (scan.unreachable) {
    // Big sites often block bots (HTTP 401/403). The health check can't run, but the AI recommendation check only
    // needs the domain name, so the visitor still gets something useful instead of a dead end.
    const blocked = scan.status === 401 || scan.status === 403;
    if (!blocked || !db || !env.ANTHROPIC_API_KEY) throw new HttpError(422, scan.message);
    const scanId = started?.id || crypto.randomUUID();
    if (!started) await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES (?, ?, NULL, NULL, '{}', ?)")
      .bind(scanId, site.hostname, nowIso()).run();
    await saveWithScan(db, scanId, rules.save);
    return json({ blocked: true, site: site.hostname, message: scan.message, scan_id: scanId, ai_check: true });
  }
  const d = scan.details;
  // Interest tracking: remember which site was scanned and how it did (no visitor identifiers), plus the homepage
  // facts the AI recommendation check needs. A failure here never breaks the scan.
  let scanId = null;
  if (db) {
    try {
      const pg = scan.home?.page || {};
      const top = JSON.stringify(scan.top_issues.slice(0, 5).map(c => ({ label: c.label, fix: c.fix, severity: c.severity })));
      const report = JSON.stringify(reportFindings(scan));
      if (started) {
        scanId = started.id;
        // The context is only replaced when it's still empty, so an AI check already running reads the same facts.
        await db.prepare("UPDATE free_scans SET score = ?, issues = ?, top_issues = ?, report = ?, context = CASE WHEN context IS NULL OR context = '{}' THEN ? ELSE context END WHERE id = ?")
          .bind(scan.score, scan.issues.length, top, report, JSON.stringify(homeContext(pg)), scanId).run();
      } else {
        scanId = crypto.randomUUID();
        await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, top_issues, report, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(scanId, site.hostname, scan.score, scan.issues.length, JSON.stringify(homeContext(pg)), top, report, nowIso()).run();
        await saveWithScan(db, scanId, rules.save);
      }
    } catch (err) { console.error("[free_scans] insert failed", err.message); scanId = null; }
  }
  return json({
    scan_id: scanId, ai_check: !!(scanId && env.ANTHROPIC_API_KEY),
    site: site.hostname, score: scan.score, speed: scan.speed, passed: scan.passed, platform: scan.home?.page?.platform || null,
    top_issues: scan.top_issues.map(c => ({ label: c.label, fix: c.fix, severity: c.severity, category: CATEGORIES[c.category]?.label || c.category })),
    more_issues: scan.more_issues, score_after_top: scan.score_after_top, compare: compareFacts(scan),
    categories: Object.entries(d.scores.categories).map(([id, c]) => ({ id, label: c.label, score: c.score })),
    coverage: d.scores.coverage, confidence: d.scores.confidence, capped: !!d.scores.capped, counts: d.scores.counts,
    alerts: d.alerts.map(a => ({ title: a.title, severity: a.severity, detected: a.detected })),
    email: d.email ? { domain: d.email.domain, spf: d.email.spf.length === 1, dmarc: !!d.email.dmarc, provider: d.email.provider, dkim: d.email.dkim_selectors.length > 0 } : null,
    domain: d.domain ? { expires: d.domain.expires, days_left: d.domain.days_left } : null,
    footprint: (() => { try { return footprintSummary(scan.data); } catch (e) { console.error("[footprint]", e.message); return null; } })(),
  });
}

/**
 * Last result of the free AI check, kept in meta for the admin page. Never fails the request.
 * engine: null for Claude (the check itself), or "openai", "gemini", "perplexity", "web_search", "simulator".
 */
async function recordAiHealth(db, { ok, status = null, detail = null, engine = null }) {
  const key = `ai_${engine ? `${engine}_` : ""}${ok ? "last_ok" : "last_error"}`;
  const value = JSON.stringify(ok ? { at: nowIso() } : { at: nowIso(), status, detail: String(detail || "").slice(0, 400) });
  await db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run()
    .catch(err => console.error("[ai-health]", err.message));
}

async function recordCheckCosts(db, events) {
  for (const ev of events) {
    await db.prepare("INSERT INTO usage_events (id, provider, operation, units, cost_usd, ok, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)")
      .bind(crypto.randomUUID(), ev.provider, ev.operation, ev.units || 1, ev.cost_usd || 0, nowIso()).run();
  }
}

// A competitor's homepage barely changes in a few hours, and popular ones come up again and again.
const RIVAL_TTL_MS = 6 * 3600_000, MAX_RIVALS = 10;
const rivalCache = new Map();

/**
 * One competitor for the comparison table (POST {scan_id, url}): the same homepage checks the visitor's own site gets.
 * The page asks for one competitor at a time, so rows fill in as they finish. Only works within an hour of a free scan.
 */
async function publicCompare({ request, env, db }) {
  const body = await readJson(request);
  const row = body.scan_id ? await db.prepare("SELECT id, hostname FROM free_scans WHERE id = ? AND created_at > ?")
    .bind(str(body.scan_id, 64), new Date(Date.now() - DAY / 24).toISOString()).first() : null;
  if (!row) throw new HttpError(404, "Run a free check first.");
  let host;
  try { host = normalize(body.url).hostname; } catch (e) { throw new HttpError(400, e.message); }
  const bare = h => h.replace(/^www\./, "");
  if (bare(host) === bare(row.hostname)) throw new HttpError(400, "That's your own website.");
  await rateLimit(db, `compare:${row.id}`, MAX_RIVALS, 3600, `A free check compares up to ${MAX_RIVALS} competitors.`);
  const saved = rivalCache.get(host);
  if (saved && Date.now() - saved.at < RIVAL_TTL_MS) return json(saved.data);
  if (!isAdmin(await getUser(db, request), env)) {
    await rateLimit(db, `compare:ip:${clientIp(request)}`, 4 * MAX_RIVALS, 3600, "You've compared a lot of competitors. Please try again in an hour.");
    await rateLimit(db, "compare:all", envNumber(env.FREE_COMPARES_PER_HOUR, 600), 3600, "Comparisons are very busy right now. Please try again in a few minutes.");
  }
  const scan = await withScanSlot(() => runScan(host, env, { psiMs: envNumber(env.FREE_SCAN_PSI_MS, 20_000) }));
  if (scan.unreachable) return json({ site: host, unreachable: true, blocked: scan.status === 401 || scan.status === 403 });
  const data = { site: host, ...compareFacts(scan) };
  if (rivalCache.size >= 500) rivalCache.delete(rivalCache.keys().next().value);
  rivalCache.set(host, { at: Date.now(), data });
  return json(data);
}

// The free check asks Claude only, unless FREE_AI_ENGINES names others, like "openai,gemini,perplexity" (each needs its
// key too). Off means silent: not asked, not offered, not mentioned to visitors or in Admin. Paid audits aren't affected.
const freeEngines = env => {
  const on = String(env.FREE_AI_ENGINES || "").toLowerCase().split(/[\s,]+/);
  return AI_PROVIDERS.filter(p => p.id !== "anthropic" && on.includes(p.id));
};
const ENGINE_RETRY_MS = 10 * 60_000;

/**
 * A saved result where ChatGPT, Gemini or Perplexity didn't answer (or wasn't switched on yet) is completed by asking
 * only those again, so one bad minute isn't shown as the answer for a week. Claude's part stays as it was.
 * Returns the completed result, or the same object when there was nothing to ask.
 */
async function askMissingEngines(db, env, saved, request, hostname) {
  const asked = id => (saved.providers || []).find(p => p.id === id);
  const due = freeEngines(env).filter(p => p.configured(env)
    && (!asked(p.id) || (asked(p.id).error && Date.now() - Date.parse(asked(p.id).asked_at || 0) > ENGINE_RETRY_MS)));
  if (!due.length) return saved;
  try { await aiCheckLimits(db, env, request); } catch { return saved; } // over the limit: show what's saved
  const events = [];
  const answers = await askEngines(env, { question: saved.question, brand: saved.brand, host: hostname }, due,
    new Budget(freeCheckCap(env), ev => events.push(ev)));
  await recordCheckCosts(db, events);
  for (const a of answers) await recordAiHealth(db, { engine: a.id, ok: !a.error, status: a.error, detail: a.detail });
  const fresh = answers.map(({ detail, ...a }) => a);
  const order = ["anthropic", "claude_web", ...AI_PROVIDERS.map(p => p.id).filter(id => id !== "anthropic")];
  return { ...saved, providers: [...(saved.providers || []).filter(p => !fresh.some(f => f.id === p.id)), ...fresh]
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) };
}

const freeCheckCap = env => envNumber(env.FREE_AI_CHECK_COST_CAP_USD, 0.2);
async function aiCheckLimits(db, env, request) {
  await rateLimit(db, `aicheck:${clientIp(request)}`, 5, 3600, "You've run several AI checks. Please try again in an hour.");
  await rateLimit(db, "aicheck:all", envNumber(env.FREE_AI_CHECKS_PER_DAY, 150), 86400,
    "The free AI check is busy today. Create a free account and we'll run it for you.");
}

/**
 * "Would an AI assistant recommend you?" for a free scan (POST {scan_id}). Uses the homepage facts saved with the
 * scan, reuses a result for the same website and keyword from the last 7 days (asking again only the assistants that
 * didn't answer), and is capped per visitor and per day. An optional keyword decides the question.
 */
async function publicAiCheck({ request, db, env }) {
  const body = await readJson(request);
  const id = str(body.scan_id, 64);
  const row = id ? await db.prepare("SELECT * FROM free_scans WHERE id = ?").bind(id).first() : null;
  if (!row) throw new HttpError(404, "Run a free scan first.");
  const admin = isAdmin(await getUser(db, request), env);
  const keyword = cleanKeyword(body.keyword);
  // A result only answers for the keyword it was asked with.
  const read = ai => { try { const r = JSON.parse(ai || "null"); return r && (r.keyword || "").toLowerCase() === keyword.toLowerCase() ? r : null; } catch { return null; } };
  if (!admin && read(row.ai)) return json(hideAi(read(row.ai)));
  const past = admin ? [] : (await db.prepare("SELECT ai, ai_mentioned FROM free_scans WHERE hostname = ? AND ai IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 20")
    .bind(row.hostname, new Date(Date.now() - 7 * DAY).toISOString()).all()).results;
  // Results saved by an older version of the check are not reused.
  const recent = past.find(r => read(r.ai)?.version === CHECK_VERSION), saved = recent ? read(recent.ai) : null;
  if (saved) {
    const out = await askMissingEngines(db, env, saved, request, row.hostname);
    await db.prepare("UPDATE free_scans SET ai = ?, ai_mentioned = ? WHERE id = ?").bind(JSON.stringify(out), recent.ai_mentioned, row.id).run();
    return json(hideAi(out));
  }
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, "The AI check isn't switched on right now.");
  if (!admin) await aiCheckLimits(db, env, request);
  const events = [];
  const budget = new Budget(freeCheckCap(env), ev => events.push(ev));
  const { engine_health: engineHealth = [], ...result } = await aiRecommendationCheck(env,
    { host: row.hostname, ...JSON.parse(row.context || "{}"), keyword }, budget, freeEngines(env));
  await recordCheckCosts(db, events);
  for (const e of engineHealth) await recordAiHealth(db, { engine: e.id, ok: e.ok, detail: e.detail });
  if (result.status === "bad_keyword") throw new HttpError(400, result.message);
  if (result.status !== "ok") {
    // Admin → Overview shows the last failure (e.g. "HTTP 400 invalid_request_error: credit balance is too low"),
    // so a broken key, empty balance or bad model setting is visible without reading server logs.
    await recordAiHealth(db, { ok: false, status: result.status, detail: result.detail || result.message || null });
    throw new HttpError(503, result.message || "The AI check didn't work this time. Please try again.");
  }
  await recordAiHealth(db, { ok: true });
  const out = { ...result, checked_at: nowIso() };
  await db.prepare("UPDATE free_scans SET ai = ?, ai_mentioned = ? WHERE id = ?").bind(JSON.stringify(out), out.mentioned ? 1 : 0, row.id).run();
  return json(hideAi(out));
}

/**
 * The Rank Simulator (POST {scan_id}), for a scan from the last hour whose AI check is done. The competitors are the ones
 * AI named, never addresses sent by the browser. The result is saved with the AI answer and reused until the homepage changes.
 * A saved result is plain JSON. A new run answers with one JSON object per line, sent as each step finishes:
 * {step: "read" | "before" | "write" | "after"}, then {result} or {error, code}.
 */
async function publicSimulate({ request, db, env, ctx }) {
  const body = await readJson(request);
  const row = body.scan_id ? await db.prepare("SELECT id, hostname, ai, context FROM free_scans WHERE id = ? AND created_at > ?")
    .bind(str(body.scan_id, 64), new Date(Date.now() - DAY / 24).toISOString()).first() : null;
  const ai = row?.ai ? JSON.parse(row.ai) : null;
  if (!ai?.question) throw new HttpError(404, "Run the AI check first.");
  const me = JSON.parse(row.context || "{}"), pageKey = createHash("sha256").update(SIM_VERSION + JSON.stringify(me)).digest("hex").slice(0, 16);
  if (ai.simulation?.page_key === pageKey) return json(ai.simulation);
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, "The simulator isn't switched on right now.");
  if (String(me.text || "").length < 80) throw new HttpError(422, "We couldn't read enough text on your homepage to test it.");
  if (!isAdmin(await getUser(db, request), env)) {
    await rateLimit(db, `simulate:${clientIp(request)}`, 3, 3600, "You've run several simulations. Please try again in an hour.");
    await rateLimit(db, "simulate:all", envNumber(env.FREE_SIMULATIONS_PER_DAY, 40), 86400, "The simulator is busy today. Please try again tomorrow.");
  }
  const bare = h => h.replace(/^www\./, ""), hosts = new Set();
  for (const r of [...(ai.recommendations || []), ...(ai.providers || []).flatMap(p => p.names || []), ...(ai.web_names || [])]) {
    if (r.is_you || !r.website) continue;
    try { const h = bare(normalize(r.website).hostname); if (h !== bare(row.hostname)) hosts.add(h); } catch { /* not a website */ }
  }
  const tooFew = "We couldn't read enough competitor websites to test this keyword. Try another one.";
  if (hosts.size < 2) throw new HttpError(422, tooFew);
  const enc = new TextEncoder();
  let open = true;
  const stream = new ReadableStream({
    start(ctl) {
      const send = o => { if (open) try { ctl.enqueue(enc.encode(`${JSON.stringify(o)}\n`)); } catch { open = false; } };
      const job = runSimulation({ db, env, row, ai, me, pageKey, hosts, tooFew }, step => send({ step }))
        .then(send, err => { console.error("[simulate]", err); send({ error: SIM_FAILED, code: "server" }); })
        .then(() => { if (open) try { ctl.close(); } catch { /* the visitor left */ } });
      ctx?.waitUntil?.(job); // finishes and is saved even if the visitor leaves
    },
    cancel() { open = false; },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

const SIM_FAILED = "The simulation didn't finish this time. Please try again.";
async function runSimulation({ db, env, row, ai, me, pageKey, hosts, tooFew }, onStep) {
  // Two more than needed, because some sites block readers.
  const read = await Promise.all([...hosts].slice(0, SIM_RIVALS + 2).map(async host => {
    const p = (await fetchPageRecord(`https://${host}/`, { ms: 8000, retries: 0 }).catch(() => null))?.page;
    return p?.text_excerpt?.length >= 80 ? { host, title: p.title, description: p.description, text: p.text_excerpt } : null;
  }));
  const rivals = read.filter(Boolean).slice(0, SIM_RIVALS);
  if (rivals.length < 2) return { error: tooFew, code: "rivals" };
  onStep("read");
  const events = [];
  const { detail, reason, code, ...sim } = await simulateRank(env, { question: ai.question, pages: [{ host: row.hostname, ...me }, ...rivals] },
    new Budget(envNumber(env.FREE_SIMULATION_COST_CAP_USD, 0.3), ev => events.push(ev)), onStep);
  await recordCheckCosts(db, events);
  if (sim.status !== "ok") {
    console.error(`[simulate] ${row.hostname}: ${detail}`);
    await recordAiHealth(db, { engine: "simulator", ok: false, status: code, detail });
    return { code, error: reason === "rewrite" ? "We couldn't write better text using only the facts on your homepage. Add a few plain sentences about what you do, for whom and where, then try again."
      : reason === "ranking" ? "AI didn't give a clear ranking for these websites this time. Please try again." : SIM_FAILED };
  }
  await recordAiHealth(db, { engine: "simulator", ok: true });
  const out = { ...sim, page_key: pageKey, checked_at: nowIso() };
  await db.prepare("UPDATE free_scans SET ai = ? WHERE id = ?").bind(JSON.stringify({ ...ai, simulation: out }), row.id).run();
  return { result: out };
}

/**
 * The free check's "hostnames in public certificate logs" (POST {scan_id}), for a scan from the last hour. crt.sh is
 * often slow, so the page asks for this after showing the scan instead of making the scan wait. Nothing is stored.
 */
async function publicCertLog({ request, db, env }) {
  if (env.FREE_SCAN_FOOTPRINT === "0") throw new HttpError(404, "This check isn't switched on.");
  const body = await readJson(request);
  const id = str(body.scan_id, 64);
  const row = id ? await db.prepare("SELECT hostname FROM free_scans WHERE id = ? AND created_at > ?")
    .bind(id, new Date(Date.now() - DAY / 24).toISOString()).first() : null;
  if (!row) throw new HttpError(404, "Run a free scan first.");
  await rateLimit(db, `certlog:${clientIp(request)}`, 10, 3600, "You've run a lot of free scans. Please try again in an hour.");
  await rateLimit(db, "certlog:all", Number(env.FREE_SCANS_PER_HOUR) || 300, 3600, "The certificate search is busy right now.");
  return json(await certificateLog(row.hostname));
}

/**
 * "Get your full report" under a free scan (POST {contact | email, scan_id}). The address or WhatsApp number is saved
 * with that scan. An email gets what was saved with the scan (never text from the browser) and the follow-up series,
 * which every email lets them leave. A WhatsApp number gets nothing automatic: a person sends the report.
 */
async function emailFreeCheck({ request, db, env, ctx }) {
  const body = await readJson(request);
  const { email, whatsapp } = contactOf(body.contact || body.email) || {};
  if (!email && !(whatsapp && body.contact)) throw new HttpError(400, body.contact ? BAD_CONTACT : "Please enter a valid email address.");
  const remember = { "set-cookie": rememberContact(request, str(body.scan_id, 64)) };
  const scan = await db.prepare("SELECT * FROM free_scans WHERE id = ? AND created_at > ?")
    .bind(str(body.scan_id, 64), new Date(Date.now() - 2 * DAY).toISOString()).first();
  if (!scan) throw new HttpError(404, "Please run the free check again, then ask for the email.");
  await rateLimit(db, `lead:${clientIp(request)}`, 5, 3600, "You've asked for several reports. Please try again in an hour.");
  await db.prepare(`UPDATE free_scans SET ${whatsapp ? "contact_whatsapp" : "contact_email"} = ?, contact_at = ? WHERE id = ?`).bind(whatsapp || email, nowIso(), scan.id).run();
  if (whatsapp) {
    const to = String(env.ADMIN_EMAILS || "").split(",").map(s => s.trim()).filter(Boolean)[0] || TEAM_EMAIL;
    const note = sendEmail(to, `Send a report on WhatsApp: ${scan.hostname}`, simpleEmail("A visitor wants their report on WhatsApp",
      `<b>${escHtml(scan.hostname)}</b><br>WhatsApp: <a href="https://wa.me/${whatsapp.slice(1)}">${escHtml(whatsapp)}</a><br><br><a href="${siteOrigin(request, env)}/api/scan/report?visitor=1&id=${encodeURIComponent(scan.id)}">Download their report</a> (for two days).`,
      "Open Admin → Visitors", `${siteOrigin(request, env)}/admin#visitors`), env).catch(err => console.error("[lead] note to the team failed", err));
    ctx?.waitUntil ? ctx.waitUntil(note) : await note;
    return json({ ok: true, via: "whatsapp" }, 200, remember);
  }
  const lead = await enrollLead(db, { email, source: "scan", hostname: scan.hostname, scanId: scan.id });
  await rateLimit(db, `lead-mail:${lead.id}`, 3, 86400, "We've already emailed this address a few times today. Please check your inbox and spam folder.");
  const hasAccount = !!(await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first());
  const report = await reportAttachment(freeReportInput(scan, await allFixes(db, request, env, scan.hostname)));
  const m = freeCheckEmail(env, { ...lead, has_account: hasAccount }, scan, !!report);
  const mail = sendEmail(email, m.subject, m.html, env, { ...followUpFields(env, lead), ...(report ? { attachments: [report] } : {}) }).catch(err => console.error("[lead] email failed", err));
  ctx?.waitUntil ? ctx.waitUntil(mail) : await mail;
  return json({ ok: true, via: "email" }, 200, remember);
}

const pdfResponse = async input => new Response(await reportPdf(input), { headers: { "content-type": "application/pdf",
  "content-disposition": `attachment; filename="${reportFilename(input.site, input.brand)}"`, "cache-control": "private, no-store", "x-robots-tag": "noindex" } });

/** Every fix in a free check's report: for admin and test accounts, and for a paid plan's own website (not any website). */
async function allFixes(db, request, env, host) {
  const user = await getUser(db, request);
  if (!unmetered(user, env)) return false;
  return noLimits(user, env) || !!(await db.prepare("SELECT 1 FROM sites WHERE user_id = ? AND status != 'removed' AND hostname IN (?, ?)").bind(user.id, ...siteNames(host)).first());
}

/** The final report of a free check as a PDF (GET ?id=<scan id>), for two days, like the emailed one. */
async function downloadFreeReport({ request, db, env, url }) {
  const scan = await db.prepare("SELECT * FROM free_scans WHERE id = ? AND created_at > ?")
    .bind(str(url.searchParams.get("id"), 64), new Date(Date.now() - 2 * DAY).toISOString()).first();
  if (!scan) return htmlPage("This report has expired", "<p>Reports can be downloaded for two days. Please run the free check again.</p>", 404);
  await rateLimit(db, `report:${clientIp(request)}`, 20, 3600, "You've downloaded many reports. Please try again in an hour.");
  // The link in our own note about a WhatsApp request (visitor=1) gives us the file that visitor should get.
  return pdfResponse(freeReportInput(scan, !url.searchParams.has("visitor") && await allFixes(db, request, env, scan.hostname)));
}

/** The final report of a finished full audit as a PDF, for the owner of the site. */
async function downloadAuditReport({ request, db, params }) {
  const user = await requireUser(db, request);
  const own = await db.prepare("SELECT id FROM audits WHERE id = ? AND user_id = ?").bind(params[0], user.id).first();
  const input = own && await auditReportInput(db, own.id);
  if (!input) throw new HttpError(404, "Report not found.");
  return pdfResponse(input);
}

/** The dashboard's "Download PDF": the site's latest full audit, or its latest homepage scan when there is none. */
async function downloadSiteReport({ request, db, env, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const audit = await db.prepare("SELECT id FROM audits WHERE site_id = ? AND status = 'complete' ORDER BY finished_at DESC LIMIT 1").bind(site.id).first();
  if (audit && featurePlan(user, env) !== "free") return pdfResponse(await auditReportInput(db, audit.id));
  const [scan, free] = await Promise.all([
    db.prepare("SELECT * FROM scans WHERE site_id = ? ORDER BY created_at DESC LIMIT 1").bind(site.id).first(),
    db.prepare("SELECT ai FROM free_scans WHERE hostname = ? AND ai IS NOT NULL ORDER BY created_at DESC LIMIT 1").bind(site.hostname).first(),
  ]);
  if (!scan) throw new HttpError(404, "There's no report for this website yet.");
  const full = unmetered(user, env);
  // Without every fix, the report offers our pass, so it stays ours.
  return pdfResponse({ ...scanReportInput(site.hostname, scan, free?.ai || null, full), brand: full ? await agencyBrand(db, user.id) : null });
}

function htmlPage(title, body, status = 200) {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escHtml(title)} | HeyRanks</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Inter,Arial,sans-serif;color:#0f1720">
<div style="max-width:460px;margin:60px auto;background:#fff;border-radius:16px;padding:28px;line-height:1.6">
<div style="font-weight:700;margin-bottom:14px"><img src="/assets/icons/icon-192.png" width="24" height="24" alt="" style="vertical-align:middle;border-radius:6px"> HeyRanks</div><h1 style="font-size:1.25rem;margin:0 0 10px">${escHtml(title)}</h1>${body}
<p style="margin-top:22px"><a href="/" style="color:#ff5a1f">Go to heyranks.com</a></p></div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

const UNSUB_DONE = "<p>You won't get any more follow-up emails from us. Emails you need for an account (login links, receipts, reports you signed up for) aren't affected.</p>";
const UNSUB_UNKNOWN = "<p>This unsubscribe link isn't valid any more. If you still get our emails, reply to one and we'll remove you.</p>";

// A page with a button rather than unsubscribing on GET, because mail scanners open every link in an email.
async function unsubscribePage({ db, url }) {
  const lead = await db.prepare("SELECT unsubscribed_at FROM leads WHERE id = ?").bind(str(url.searchParams.get("id"), 64)).first();
  if (!lead) return htmlPage("Link not recognised", UNSUB_UNKNOWN, 404);
  if (lead.unsubscribed_at) return htmlPage("You're unsubscribed", UNSUB_DONE);
  return htmlPage("Stop these emails?", `<p>You'll stop getting HeyRanks follow-up emails.</p>
<form method="post"><button type="submit" style="background:#0f1720;color:#fff;border:0;border-radius:99px;padding:11px 26px;font-weight:700;font-size:.95rem;cursor:pointer">Unsubscribe</button></form>`);
}

async function unsubscribe({ db, url }) {
  return await unsubscribeLead(db, str(url.searchParams.get("id"), 64))
    ? htmlPage("You're unsubscribed", UNSUB_DONE) : htmlPage("Link not recognised", UNSUB_UNKNOWN, 404);
}

/** The answers each visitor survey accepts (fixed keys, so they can be counted). Labels live in index.html and admin.html. */
export const FEEDBACK_CHOICES = {
  objection: ["too_expensive", "need_proof", "unsure_ai_matters", "want_done_for_you", "missing_feature", "just_exploring"],
};

/** One-tap survey answer (POST {source, answer, comment?}). Anonymous; capped per visitor. */
async function publicFeedback({ request, db }) {
  const body = await readJson(request);
  const source = str(body.source, 30), answer = str(body.answer, 40);
  if (!FEEDBACK_CHOICES[source]?.includes(answer)) throw new HttpError(400, "Please pick one of the options.");
  await rateLimit(db, `feedback:${clientIp(request)}`, 10, 3600, "Thanks, we've got your answers.");
  await db.prepare("INSERT INTO feedback (id, source, answer, comment, page, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), source, answer, str(body.comment, 500) || null, str(body.page, 64) || null, nowIso()).run();
  return json({ ok: true });
}

// ─── free tools ───────────────────────────────────────────────────────────────

/** Free llms.txt generator. Reads only public pages of the site; nothing about the site is stored. */
async function llmsTxtTool({ request, db }) {
  const body = await readJson(request);
  let site;
  try { site = normalize(body.url); } catch (e) { throw new HttpError(400, e.message); }
  await rateLimit(db, `llmstxt:${clientIp(request)}`, 10, 3600, "You've made a lot of drafts this hour. Please try again later, or use the template below.");
  try {
    return json(await withScanSlot(() => draftLlmsTxt(site.hostname)));
  } catch (err) {
    if (err instanceof DraftError) throw new HttpError(422, err.message);
    throw err;
  }
}

// ─── white-label / business proposal requests ─────────────────────────────────

export const PARTNER_KINDS = { white_label: "White-label (agency)", business: "Business with many websites", contact: "Contact form" };
export const CONTACT_TOPICS = ["A free check or report", "Buying or \"We do it for you\"", "A payment or refund", "My account", "Something else"];
export const PARTNER_SIZES = ["1-5", "6-20", "21-50", "51-200", "200+"];
export const PARTNER_NEEDS = {
  branded_reports: "Our logo and name on client reports",
  one_login: "One login for all websites",
  own_email: "Reports emailed from our address",
  custom_questions: "Our own AI questions per website",
  city_questions: "AI questions for each city or branch",
  combined_report: "One combined monthly report",
  invoice: "One GST invoice for all websites",
  named_contact: "A named contact on WhatsApp",
  export: "Data export or API",
  referral_link: "A referral link to share",
};
export const PARTNER_STATUSES = ["new", "contacted", "proposal_sent", "won", "lost"];
const TEAM_EMAIL = "info@heyranks.com";
const NAME_MAX = 100, NOTES_MAX = 1500;

/** A request from /white-label, /business or /contact (a message: no company or number of websites). Saved, then emailed to the team. Nothing is sent to the requester. */
async function partnerRequest({ request, db, env, ctx }) {
  const body = await readJson(request);
  if (str(body.website_url, 10)) return json({ ok: true }, 201); // honeypot: bots fill every field
  const kind = str(body.kind, 20);
  if (!PARTNER_KINDS[kind]) throw new HttpError(400, "Unknown request type.");
  // One character over the limit is kept, so text that is too long is refused below and never cut without saying so.
  const name = str(body.name, NAME_MAX + 1), notes = str(body.notes, NOTES_MAX + 1);
  const company = str(body.company, 150), email = str(body.email, 254).toLowerCase(), phone = str(body.phone, 30);
  if (name.length < 2 || !/\p{L}/u.test(name)) throw new HttpError(400, "Please enter your name, using letters."); // letters of any script
  if (name.length > NAME_MAX) throw new HttpError(400, `Please shorten your name to ${NAME_MAX} characters or fewer.`);
  const contact = kind === "contact", topic = contact ? str(body.topic, 60) : null;
  if (!contact && company.length < 2) throw new HttpError(400, "Please enter your company name.");
  if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address.");
  if (phone && ((phone.match(/\d/g) || []).length < 7 || /[^\d\s+()-]/.test(phone))) throw new HttpError(400, "Please enter a phone or WhatsApp number with its country code, or leave it empty.");
  const sites = contact ? "" : str(body.sites, 10);
  if (contact && !CONTACT_TOPICS.includes(topic)) throw new HttpError(400, "Please choose what it's about.");
  if (contact && (notes.length < 10 || !/[\p{L}\p{N}]/u.test(notes))) throw new HttpError(400, "Please write a short message in words, at least 10 characters.");
  if (notes.length > NOTES_MAX) throw new HttpError(400, `Your message is too long. Please keep it to ${NOTES_MAX.toLocaleString("en")} characters, or email ${TEAM_EMAIL}.`);
  if (!contact && !PARTNER_SIZES.includes(sites)) throw new HttpError(400, "Please choose how many websites.");
  let website = null;
  if (str(body.website, 200)) { try { website = normalize(body.website).hostname; } catch { throw new HttpError(400, "Please check your website address."); } }
  const needs = [...new Set((Array.isArray(body.needs) ? body.needs : []).map(n => str(n, 40)).filter(n => PARTNER_NEEDS[n]))];
  const details = { needs, industry: str(body.industry, 80) || null, cities: str(body.cities, 200) || null, role: str(body.role, 80) || null, notes: notes || null, ...(contact ? { topic } : {}) };
  await rateLimit(db, `partner:${clientIp(request)}`, 5, 3600, `This message was not sent, because you've already sent 5 in the last hour. Please try again later, or email ${TEAM_EMAIL}.`);

  const id = crypto.randomUUID(), now = nowIso();
  await db.prepare(`INSERT INTO partner_requests (id, kind, name, company, email, phone, website, sites, details, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, kind, name, company, email, phone, website, sites, JSON.stringify(details), now, now).run();

  const rows = contact ? [["About", topic], ["Name", name], ["Email", email], ["Phone / WhatsApp", phone || "–"], ["Website", website || "–"], ["Message", details.notes]]
    : [["Type", PARTNER_KINDS[kind]], ["Name", name], ["Company", company], ["Email", email], ["Phone / WhatsApp", phone], ["Website", website || "–"],
    ["Websites", sites], ["Industry", details.industry || "–"], ["Cities", details.cities || "–"], ["Their work", details.role || "–"],
    ["Wants", needs.map(n => PARTNER_NEEDS[n]).join("; ") || "–"], ["Notes", details.notes || "–"]];
  const to = String(env.ADMIN_EMAILS || "").split(",").map(s => s.trim()).filter(Boolean)[0] || TEAM_EMAIL;
  // Contact messages also go to the address shown on the page. Separate emails, so one bad inbox can't stop the other.
  const inboxes = contact ? [...new Set([to, TEAM_EMAIL])] : [to];
  const mail = Promise.all(inboxes.map(inbox => sendEmail(inbox, contact ? `Contact form: ${topic} (${name})` : `New ${PARTNER_KINDS[kind]} request: ${company}`,
    simpleEmail(contact ? "New message from the contact page" : `New ${PARTNER_KINDS[kind].toLowerCase()} request`, `<table cellpadding="4" style="font-size:.9rem">${rows.map(([k, v]) => `<tr><td style="color:#64748b;vertical-align:top">${escHtml(k)}</td><td>${escHtml(v)}</td></tr>`).join("")}</table>`,
      "Open Admin → Partner requests", `${siteOrigin(request, env)}/admin#partners`), env, { reply_to: email })))
    .catch(err => console.error("[partners] email failed", err));
  ctx?.waitUntil ? ctx.waitUntil(mail) : await mail;
  return json({ ok: true }, 201);
}

async function adminPartners({ request, db, env, url }) {
  await requireAdmin(db, request, env);
  const status = url.searchParams.get("status");
  const { results } = await db.prepare(`SELECT * FROM partner_requests ${PARTNER_STATUSES.includes(status) ? "WHERE status = ?" : ""} ORDER BY created_at DESC LIMIT 200`)
    .bind(...(PARTNER_STATUSES.includes(status) ? [status] : [])).all();
  return json({ requests: results.map(r => ({ ...r, details: parseJson(r.details, {}) })), kinds: PARTNER_KINDS, needs: PARTNER_NEEDS, statuses: PARTNER_STATUSES });
}

async function adminUpdatePartner({ request, db, env, params }) {
  await requireAdmin(db, request, env);
  const body = await readJson(request);
  const r = await db.prepare("SELECT * FROM partner_requests WHERE id = ?").bind(params[0]).first();
  if (!r) throw new HttpError(404, "Request not found.");
  if (body.status !== undefined && !PARTNER_STATUSES.includes(body.status)) throw new HttpError(400, `Status must be one of ${PARTNER_STATUSES.join(", ")}.`);
  await db.prepare("UPDATE partner_requests SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?")
    .bind(body.status ?? r.status, body.admin_note !== undefined ? str(body.admin_note, 1000) || null : r.admin_note, nowIso(), r.id).run();
  return json({ ok: true });
}

// ─── "Feature my site": owner opt-in, admin approval, then a public "recently audited" list ─────────────────
// Only websites whose owner asked AND an admin approved are ever shown. A scan alone never puts a site on the page.
const FEATURE_STATUSES = ["pending", "approved", "rejected"];

async function publicFeatureRequest({ request, db }) {
  const body = await readJson(request);
  if (body.owner !== true) throw new HttpError(400, "Please confirm you own or manage this website.");
  const id = str(body.scan_id, 64);
  const row = id ? await db.prepare("SELECT id, hostname, score, created_at FROM free_scans WHERE id = ?").bind(id).first() : null;
  if (!row || row.score === null || row.score === undefined) throw new HttpError(404, "Run a free scan of your website first.");
  if (row.created_at < new Date(Date.now() - DAY).toISOString()) throw new HttpError(410, "This scan is more than a day old. Please scan your website again.");
  await rateLimit(db, `feature:${clientIp(request)}`, 5, 3600, "You've sent several requests. Please try again in an hour.");
  const cur = await db.prepare("SELECT status FROM featured_sites WHERE hostname = ?").bind(row.hostname).first();
  if (cur?.status === "approved") {
    await db.prepare("UPDATE featured_sites SET scan_id = ?, score = ? WHERE hostname = ?").bind(row.id, row.score, row.hostname).run();
    return json({ ok: true, status: "approved" });
  }
  // A rejected site stays rejected: asking again doesn't put it back in the queue.
  if (cur?.status === "rejected") return json({ ok: true, status: "pending" });
  await db.prepare(`INSERT INTO featured_sites (hostname, scan_id, score, status, requested_at) VALUES (?, ?, ?, 'pending', ?)
                    ON CONFLICT(hostname) DO UPDATE SET scan_id = excluded.scan_id, score = excluded.score, requested_at = excluded.requested_at`)
    .bind(row.hostname, row.id, row.score, nowIso()).run();
  return json({ ok: true, status: "pending" });
}

/** The site's own icon from its homepage <link rel="icon">, else /favicon.ico if it exists; "" when there's none. */
export async function findSiteIcon(hostname) {
  const home = await fetchPublic(`https://${hostname}/`, 8000);
  if (home.ok && home.text) {
    const links = [...home.text.matchAll(/<link\b[^>]*>/gi)].map(m => m[0])
      .filter(tag => /\brel\s*=\s*["']?[^"'>]*\bicon\b/i.test(tag));
    const href = tag => (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
    const size = tag => Number((tag.match(/\bsizes\s*=\s*["'](\d+)x/i) || [])[1] || 0);
    // Prefer a crisp one: 32px or bigger, then any.
    const pick = links.filter(href).sort((a, b) => (size(b) >= 32) - (size(a) >= 32) || size(a) - size(b))[0];
    if (pick) {
      try {
        const u = new URL(href(pick), home.finalUrl);
        if (u.protocol === "https:") return u.toString().slice(0, 500);
      } catch { /* bad href: try /favicon.ico */ }
    }
  }
  const ico = await fetchPublic(`https://${hostname}/favicon.ico`, 5000, { method: "HEAD" });
  return ico.status >= 200 && ico.status < 300 ? `https://${hostname}/favicon.ico` : "";
}
async function storeIcon(db, hostname) {
  const icon = await findSiteIcon(hostname).catch(() => "");
  await db.prepare("UPDATE featured_sites SET icon = ? WHERE hostname = ?").bind(icon, hostname).run();
  return icon;
}

async function publicFeatured({ db, ctx }) {
  // The four websites listed by the first setup (lib/schema.js) had no saved audit behind "recently audited". They show
  // only once their owner has asked with a real scan, or an admin has added them again.
  const { results } = await db.prepare(`SELECT hostname, icon FROM featured_sites WHERE status = 'approved'
    AND NOT (scan_id IS NULL AND requested_at = decided_at AND hostname IN ('www.dexosoftsolutions.com', 'www.checkmyplot.com', 'www.futuregain.in', 'pixoverstudios.com'))
    ORDER BY decided_at DESC LIMIT 24`).all();
  // Icons not looked up yet are found in the background and show from the next visit.
  const missing = results.filter(r => r.icon === null).slice(0, 4);
  if (missing.length) {
    const work = Promise.all(missing.map(r => storeIcon(db, r.hostname))).catch(() => {});
    ctx?.waitUntil ? ctx.waitUntil(work) : await work;
  }
  return json({ sites: results.map(r => ({ host: r.hostname, icon: r.icon || null })) }, 200, { "cache-control": "public, max-age=300" });
}

async function adminFeatured({ request, db, env }) {
  await requireAdmin(db, request, env);
  const { results } = await db.prepare(`SELECT * FROM featured_sites
    ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, requested_at DESC LIMIT 200`).all();
  return json({ sites: results, statuses: FEATURE_STATUSES });
}

/** Admin adds a website straight to the list (the owner agreed some other way, e.g. by message). */
async function adminAddFeatured({ request, db, env }) {
  await requireAdmin(db, request, env);
  const body = await readJson(request);
  let host;
  try { host = normalize(str(body.website, 200)).hostname.toLowerCase(); } catch (e) { throw new HttpError(400, "Enter a website, like example.com."); }
  if (!/^[\w.-]+$/.test(host)) throw new HttpError(400, "Enter a website, like example.com.");
  const now = nowIso();
  await db.prepare(`INSERT INTO featured_sites (hostname, status, requested_at, decided_at) VALUES (?, 'approved', ?, ?)
                    ON CONFLICT(hostname) DO UPDATE SET status = 'approved', decided_at = excluded.decided_at`).bind(host, now, now).run();
  await storeIcon(db, host);
  return json({ ok: true, hostname: host }, 201);
}

async function adminUpdateFeatured({ request, db, env, params }) {
  await requireAdmin(db, request, env);
  const body = await readJson(request);
  if (!FEATURE_STATUSES.includes(body.status)) throw new HttpError(400, `Status must be one of ${FEATURE_STATUSES.join(", ")}.`);
  const r = await db.prepare("UPDATE featured_sites SET status = ?, decided_at = ? WHERE hostname = ?").bind(body.status, nowIso(), params[0]).run();
  if (!r.meta?.changes) throw new HttpError(404, "No request for that website.");
  return json({ ok: true });
}

/** Real free checks of the last 30 days for the home page, by kind of business and city only (lib/recent.js). Cached for an hour. */
async function publicRecent({ db, env }) {
  const { results } = await db.prepare(`SELECT hostname, score, ai FROM ${ownData(env).publicScans} WHERE created_at >= ? AND score IS NOT NULL AND ai IS NOT NULL
    ORDER BY created_at DESC LIMIT 100`).bind(new Date(Date.now() - 30 * DAY).toISOString()).all();
  return json({ checks: recentChecks(results) }, 200, { "cache-control": "public, max-age=300, s-maxage=3600" });
}

async function publicStats({ db }) {
  const real = "user_id NOT IN (SELECT id FROM users WHERE role = 'demo')";
  const row = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM sites WHERE ${real} AND status != 'removed') AS sites,
      (SELECT COUNT(*) FROM scans WHERE ${real}) AS scans,
      (SELECT COALESCE(SUM(checks_count), 0) FROM scans WHERE ${real}) AS checks,
      (SELECT COALESCE(SUM(issues_count), 0) FROM scans WHERE ${real}) AS issues,
      (SELECT COUNT(*) FROM reports WHERE ${real} AND emailed_at IS NOT NULL) AS reports_sent,
      (SELECT COUNT(DISTINCT hostname) FROM free_scans) AS free_sites,
      (SELECT COALESCE(SUM(issues), 0) FROM free_scans) AS free_issues,
      (SELECT COUNT(*) FROM free_scans WHERE ai IS NOT NULL) AS ai_checks`).first();
  return json(row, 200, { "cache-control": "public, max-age=300" });
}

/** Dollars go through Dodo when it's set up; everything else through Cashfree. */
const payProvider = (env, currency) => (currency === "USD" && dodoConfigured(env) ? "dodo" : cashfreeConfigured(env) ? "cashfree" : null);

// On a preview deployment only, TEST_COUNTRY stands in for the visitor's country, to try the dollar checkout from India.
const visitorCountry = (request, env) => (env?.VERCEL_ENV === "preview" && env.TEST_COUNTRY) || request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry") || null;

// Google Ads (public tag ids, not secrets). Loaded only in the countries the ads run in: none of them needs the consent
// banner that the UK, EU and Switzerland do. Never on preview deployments, so test purchases and checks aren't counted.
const ADS_COUNTRIES = new Set(["IN", "US", "CA", "AU", "NZ", "SG", "ZA"]);
const googleAds = (env, country) => env.VERCEL_ENV !== "preview" && ADS_COUNTRIES.has((country || "").toUpperCase())
  ? { id: env.GOOGLE_ADS_ID || "AW-18656697258", purchase: env.GOOGLE_ADS_PURCHASE_LABEL || "rGxKCJ6T09QdEKq3msBF",
    free_check: env.GOOGLE_ADS_FREE_CHECK_LABEL || "C2VKCKGcwNkdEKq3msBF" } : null;

// Google Analytics and the Meta Pixel set cookies, which need a yes first in the EU, EEA, UK and Switzerland. We don't ask:
// they simply aren't loaded there. Our own visit records use no cookies and work everywhere.
const ASK_FIRST = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH".split(" "));

async function publicConfig({ request, env }) {
  const country = visitorCountry(request, env);
  const cookies = !ASK_FIRST.has((country || "").toUpperCase());
  const charge = chargeCurrency(env, country);
  // Rupees in India, dollars elsewhere. When the country isn't known: dollars, or rupees with PRICE_DISPLAY=INR.
  const india = (country || "").toUpperCase() === "IN";
  const shown = india || (!country && PRICE_DISPLAY === "INR") ? charge : "USD";
  return json({
    cashfree: cashfreeConfigured(env) ? { mode: cashfreeMode(env) } : null,
    dodo: dodoConfigured(env) ? { mode: dodoMode(env) } : null,
    // Who takes this visitor's payment: "dodo", "cashfree", or null when online payment is off for them.
    pay_with: payProvider(env, charge),
    payment_links: { "180day": env.PAYMENT_LINK_180DAY || null },
    google_login: googleConfigured(env),
    // The assistants the free check can ask; the homepage shows a tick box for each.
    ai_check: AI_PROVIDERS.filter(p => p.configured(env) && (p.id === "anthropic" || freeEngines(env).includes(p))).map(p => publicEngine(p.id)),
    plans: PLANS,
    currency: PRICE_CURRENCY,
    // What this visitor pays for the 180-Day Pass, in minor units of `currency` (cents or paise).
    price: { currency: charge, amount: planPrice("180day", charge) },
    offer: publicOffer(undefined, charge),
    // What the pages show: this visitor's own price, in rupees in India and dollars elsewhere (and the launch offer in the same currency); `price` is what's charged.
    display: { currency: shown, amount: planPrice("180day", shown, charge) },
    offer_display: publicOffer(undefined, shown, charge),
    dfy_display: { currency: shown, amount: dfyPrice(shown) },
    dfy_price: { currency: CASHFREE_CURRENCY, amount: dfyPrice(CASHFREE_CURRENCY) }, // what's charged, wherever the visitor is
    country,
    // Public marketing tag ids (not secrets); assets/track.js loads a tag only when its id is set.
    analytics: {
      ga4: cookies ? env.GA4_MEASUREMENT_ID || "G-G5M89Q6DKE" : null, // HeyRanks GA4 property; env var overrides
      google_ads: googleAds(env, country),
      // HeyRanks dataset in the DexoSoft Solutions business; env var overrides. Not on previews, so test sign-ups aren't counted.
      meta_pixel: cookies && env.VERCEL_ENV !== "preview" ? env.META_PIXEL_ID || "2437690916997017" : null,
    },
  }, 200, { "cache-control": "public, max-age=60" });
}

async function trackVisit({ request, db, env }) {
  const body = await readJson(request);
  const path = str(body.path, 64).toLowerCase().replace(/\/+$/, "") || "/";
  if (!/^\/[a-z0-9\-/]*$/.test(path)) throw new HttpError(400, "Bad path.");
  const skip = new Response(null, { status: 204 });
  if (isBot(request.headers.get("user-agent") || "")) return skip;
  // Your own browsing as an admin doesn't count as traffic.
  const user = await getUser(db, request);
  if (isAdmin(user, env) || user?.role === "demo") return skip;
  // A runaway script can't flood the table: past 300 page views (or engagement updates) an hour from one visitor, stop recording.
  try { await rateLimit(db, `${body.type === "engage" ? "pve" : "pvr"}:${await sha256(`${clientIp(request)}|${request.headers.get("user-agent")}`)}`, body.type === "engage" ? 600 : 300, 3600); }
  catch { return skip; }

  if (body.type === "engage") {
    await recordEngagement(db, body, path);
    return skip;
  }
  await recordVisit(db, request, env, body, path, user?.id);
  const day = nowIso().slice(0, 10);
  // Unique-visitor marker: a hash in rate_limits that expires tomorrow. The IP itself is never stored.
  const key = `pv:${await sha256(`${clientIp(request)}|${day}|${path}`)}`;
  const first = await db.prepare("INSERT OR IGNORE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)")
    .bind(key, new Date(Date.now() + DAY).toISOString()).run();
  const unique = first.meta?.changes ? 1 : 0;
  await db.prepare(`INSERT INTO page_views (day, path, views, visitors) VALUES (?, ?, 1, ?)
    ON CONFLICT (day, path) DO UPDATE SET views = views + 1, visitors = visitors + excluded.visitors`).bind(day, path, unique).run();
  return new Response(null, { status: 204 });
}

// ─── auth ─────────────────────────────────────────────────────────────────────

// Email can be proved wherever email can be sent. On Vercel it always must be: a missing key stops sign-ups there
// instead of letting unproved addresses in. Without a key elsewhere (local development, tests) the code is skipped.
const signupNeedsCode = env => !!(env.RESEND_API_KEY || env.VERCEL_ENV);

/**
 * Name, email and password, with an optional phone number. First call: checks the form and emails a 6-digit code
 * ({ code_sent: true }). Second call, the same form plus `code`: creates the account and logs in.
 */
async function signup(c) {
  const { request, db, env } = c;
  const body = await readJson(request);
  await rateLimit(db, `signup:${clientIp(request)}`, 30, 3600);

  const name = str(body.name, 80);
  if (name.length < 2 || !/\p{L}/u.test(name)) throw new HttpError(400, "Please enter your name.");
  const email = str(body.email, 254).toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address.");
  if (!body.password) throw new HttpError(400, "Please choose a password.");
  const password = checkPasswordRules(body.password, email);
  const typed = str(body.phone, 24), phone = typed ? whatsappE164(typed) : null;
  if (typed && !phone) throw new HttpError(400, "Please check the phone number. Outside India, start with + and your country code.");
  const company = str(body.company, 120) || null;
  let hostname = null;
  if (str(body.website, 255)) {
    try { hostname = normalize(body.website).hostname; } catch (e) { throw new HttpError(400, e.message); }
  }
  const taken = () => new HttpError(409, "An account with this email already exists. Log in instead, or use “Forgot password?” to set a new password.");
  if (await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) throw taken();

  const proveEmail = signupNeedsCode(env);
  if (proveEmail && !body.code) {
    await rateLimit(db, `signup-code:${email}`, 5, 3600, "We've sent several codes to this email. Please wait an hour, then try again.");
    const code = await createSignupCode(db, email);
    const sent = await sendEmail(email, `${code} is your HeyRanks code`, simpleEmail("Confirm your email",
      `Type this code on the sign-up page to finish creating your account:<div style="font-size:2rem;font-weight:700;letter-spacing:.3em;color:#0f1720;margin:18px 0">${code}</div>It works for 15 minutes. HeyRanks will never ask you for it by phone or chat. If you didn't ask for an account, ignore this email and nothing will be created.`), env);
    if (!sent.ok) throw new HttpError(502, "We couldn't send the code just now. Please check the address and try again in a minute.");
    return json({ code_sent: true, email });
  }
  if (proveEmail) await checkSignupCode(db, email, body.code);

  const id = crypto.randomUUID(), now = nowIso();
  const made = await db.prepare(`INSERT OR IGNORE INTO users (id, email, name, company, whatsapp, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, email, name, company, phone, await hashPassword(password), now, now).run();
  if (!made.meta?.changes) throw taken(); // created in another tab meanwhile
  if (hostname) {
    // last_weekly_at = now: the first scan runs from the dashboard; the first weekly report comes next Monday.
    await db.prepare(`INSERT INTO sites (id, user_id, hostname, keywords, created_at, last_weekly_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), id, hostname, JSON.stringify(parseKeywords(body.keywords)), now, now).run();
  }
  if (proveEmail) {
    await db.prepare("DELETE FROM signup_codes WHERE email = ?").bind(email).run();
    await markVerified(db, id); // also applies any payment made with this email before the account existed
  }
  return json({ ok: true }, 200, { "set-cookie": await createSession(db, request, id) });
}

async function login({ request, db }) {
  const body = await readJson(request);
  const email = str(body.email, 254).toLowerCase();
  await rateLimit(db, `login:${email}`, 10, 900);
  await rateLimit(db, `login-ip:${clientIp(request)}`, 50, 900);

  const user = isEmail(email) ? await db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first() : null;
  const ok = await verifyPassword(body.password, user?.password_hash);
  if (user && !user.password_hash)
    throw new HttpError(400, "This account doesn't have a password yet. Use “Continue with Google” if you joined that way, or “Forgot password?” to set one.");
  if (!user || !ok) throw new HttpError(401, "Wrong email or password.");
  if (user.status !== "active") throw new HttpError(403, "This account is disabled. Contact info@heyranks.com.");
  if (needsRehash(user.password_hash)) await db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?")
    .bind(await hashPassword(String(body.password)), user.id, user.password_hash).run();
  return json({ ok: true }, 200, { "set-cookie": await createSession(db, request, user.id) });
}

async function logout({ request, db }) {
  return json({ ok: true }, 200, { "set-cookie": await destroySession(db, request) });
}

async function sendMagicLink(c) {
  const body = await readJson(c.request);
  const email = str(body.email, 254).toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address.");
  await rateLimit(c.db, `magic:${email}`, 5, 3600);
  await rateLimit(c.db, `magic-ip:${clientIp(c.request)}`, 20, 3600);
  const user = await c.db.prepare("SELECT id, email FROM users WHERE email = ? AND status = 'active'").bind(email).first();
  if (user) await emailLoginLink(c, user, 15, "Confirm your HeyRanks email", "Click below to confirm your email address and log in. The link works once and expires in 15 minutes.");
  // Same answer whether or not the account exists, so this can't be used to discover emails.
  return json({ ok: true });
}

// ─── Continue with Google (OAuth 2.0 authorization code flow with PKCE) ──────
//   1. /api/auth/google sends the visitor to Google with a random `state` and a PKCE challenge, and keeps the
//      state, the PKCE verifier and where to go next in a short-lived HttpOnly cookie (path /api/auth/google).
//   2. Google sends them back to /api/auth/google/callback. The state must match the cookie (so nobody can log a
//      victim into the attacker's account), the code is exchanged with the verifier, and the profile comes from
//      Google's OpenID userinfo endpoint. Only a Google-verified email address is accepted.
//   3. The account is found by Google id, else by email (and linked), else created already verified.
//   Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, with <SITE_URL>/api/auth/google/callback as a redirect URI.
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const OAUTH_COOKIE = "hr_oauth";
export const googleConfigured = env => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const safeNext = v => (typeof v === "string" && /^\/(?!\/)[\w\-/?=&.%#]*$/.test(v) ? v : null);
const oauthCookie = (request, value, maxAge) =>
  `${OAUTH_COOKIE}=${value}; Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(request) ? "; Secure" : ""}`;
function redirectTo(location, cookies = []) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}
const googleRedirectUri = (request, env) => `${siteOrigin(request, env)}/api/auth/google/callback`;

// ─── Google Search Console (see lib/gsc.js) ─────────────────────────────────────
const GSC_COOKIE = "hr_gsc";
const gscCookie = (request, value, maxAge) =>
  `${GSC_COOKIE}=${value}; Path=/api/gsc; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(request) ? "; Secure" : ""}`;
const gscRedirectUri = (request, env) => `${siteOrigin(request, env)}/api/gsc/callback`;

async function gscConnect({ request, db, env, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  if (!googleConfigured(env)) return redirectTo("/dashboard?gsc=off");
  const state = randomToken(24), verifier = randomToken(48);
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: gscRedirectUri(request, env), response_type: "code", scope: GSC_SCOPE,
    access_type: "offline", prompt: "consent", include_granted_scopes: "false", state,
    code_challenge: await sha256(verifier), code_challenge_method: "S256",
  });
  return redirectTo(`${GOOGLE_AUTH_URL}?${q}`, [gscCookie(request, `${state}.${verifier}.${site.id}`, 600)]);
}

async function gscCallback({ request, db, env, url }) {
  const clear = gscCookie(request, "", 0);
  const back = code => redirectTo(`/dashboard?gsc=${code}`, [clear]);
  const user = await getUser(db, request);
  if (!user) return redirectTo("/login?next=/dashboard", [clear]);
  if (!googleConfigured(env)) return back("off");
  try { await rateLimit(db, `gsc:${user.id}`, 20, 3600); } catch { return back("rate"); }
  if (url.searchParams.get("error")) return back("cancelled");
  const [s, verifier, siteId] = String(getCookie(request, GSC_COOKIE) || "").split(".");
  const state = url.searchParams.get("state") || "", code = url.searchParams.get("code");
  if (!s || !verifier || !siteId || !state || !safeEqual(state, s) || !code) return back("expired");
  const site = await db.prepare("SELECT * FROM sites WHERE id = ? AND user_id = ? AND status != 'removed'").bind(siteId, user.id).first();
  if (!site) return back("expired");
  let tokens;
  try {
    const r = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: gscRedirectUri(request, env), grant_type: "authorization_code", code_verifier: verifier }),
      signal: AbortSignal.timeout(10_000),
    });
    tokens = await r.json().catch(() => ({}));
    if (!r.ok || !tokens.refresh_token) { console.error("[gsc] token exchange failed", r.status, tokens.error || "no refresh token"); return back("failed"); }
    if (!String(tokens.scope || "").includes(GSC_SCOPE)) return back("scope");
  } catch (err) { console.error("[gsc] token request failed", err?.name || err); return back("failed"); }
  let property = null;
  try { ({ property } = await findProperty(env, tokens.refresh_token, site.hostname)); } catch (err) { console.error("[gsc] list sites failed", err.message); }
  await db.prepare("UPDATE sites SET gsc_token = ?, gsc_property = ?, gsc_connected_at = ?, gsc_data = NULL, gsc_fetched_at = NULL WHERE id = ?")
    .bind(await sealToken(env, tokens.refresh_token), property, nowIso(), site.id).run();
  return back(property ? "connected" : "noproperty");
}

/** The site's Google searches from Search Console (last 28 days), or why there are none. */
async function gscData({ request, db, env, params, url }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  if (!site.gsc_token) return json({ connected: false, available: googleConfigured(env) });
  const fresh = site.gsc_fetched_at && Date.now() - Date.parse(site.gsc_fetched_at) < GSC_CACHE_MS && url.searchParams.get("refresh") !== "1";
  if (fresh && site.gsc_data) return json({ connected: true, ...parseJson(site.gsc_data, {}) });
  let token;
  try { token = await openToken(env, site.gsc_token); } catch { return json({ connected: false, available: googleConfigured(env), message: "Please connect Search Console again." }); }
  try {
    let property = site.gsc_property;
    if (!property) {
      ({ property } = await findProperty(env, token, site.hostname));
      if (!property) return json({ connected: true, property: null, hostname: site.hostname });
      await db.prepare("UPDATE sites SET gsc_property = ? WHERE id = ?").bind(property, site.id).run();
    }
    const data = await fetchPerformance(env, token, property);
    await db.prepare("UPDATE sites SET gsc_data = ?, gsc_fetched_at = ? WHERE id = ?").bind(JSON.stringify(data), nowIso(), site.id).run();
    return json({ connected: true, ...data });
  } catch (err) {
    if (err.revoked) {
      await db.prepare("UPDATE sites SET gsc_token = NULL, gsc_data = NULL, gsc_fetched_at = NULL WHERE id = ?").bind(site.id).run();
      return json({ connected: false, available: true, message: "Google says access was removed. Connect Search Console again to see your searches." });
    }
    console.error("[gsc] fetch failed", err.message);
    if (site.gsc_data) return json({ connected: true, stale: true, ...parseJson(site.gsc_data, {}) });
    throw new HttpError(502, "Search Console didn't answer just now. Please try again in a minute.");
  }
}

async function gscDisconnect({ request, db, env, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  if (site.gsc_token) {
    // Also tell Google to forget the access (best effort).
    try {
      const token = await openToken(env, site.gsc_token);
      await fetch(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({ token })}`, { method: "POST", signal: AbortSignal.timeout(8000) });
    } catch { /* cleared below either way */ }
  }
  await db.prepare("UPDATE sites SET gsc_token = NULL, gsc_property = NULL, gsc_connected_at = NULL, gsc_data = NULL, gsc_fetched_at = NULL WHERE id = ?").bind(site.id).run();
  return json({ ok: true });
}

async function googleStart({ request, env, url }) {
  if (!googleConfigured(env)) return redirectTo("/login?error=google_off");
  const state = randomToken(24), verifier = randomToken(48);
  let website = null;
  try { if (url.searchParams.get("website")) website = normalize(url.searchParams.get("website")).hostname; } catch { /* ignored: it can be added later */ }
  const saved = { s: state, v: verifier, n: safeNext(url.searchParams.get("next")), w: website, p: ["180day", DFY_PLAN].find(p => p === url.searchParams.get("plan")) || null };
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: googleRedirectUri(request, env), response_type: "code",
    scope: "openid email profile", state, code_challenge: await sha256(verifier), code_challenge_method: "S256", prompt: "select_account",
  });
  return redirectTo(`${GOOGLE_AUTH_URL}?${params}`, [oauthCookie(request, encodeURIComponent(JSON.stringify(saved)), 600)]);
}

async function googleCallback({ request, db, env, url }) {
  const clear = oauthCookie(request, "", 0);
  // The login page turns these codes into messages; no text from the URL is ever shown.
  const fail = code => redirectTo(`/login?error=google_${code}`, [clear]);
  if (!googleConfigured(env)) return fail("off");
  try { await rateLimit(db, `google:${clientIp(request)}`, 20, 300); } catch { return fail("rate"); }
  if (url.searchParams.get("error")) return fail("cancelled");

  const saved = parseJson(getCookie(request, OAUTH_COOKIE) || "null", null);
  const state = url.searchParams.get("state") || "", code = url.searchParams.get("code");
  if (!saved?.s || !saved.v || !state || !safeEqual(state, saved.s)) return fail("expired");
  if (!code) return fail("failed");

  let profile;
  try {
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: googleRedirectUri(request, env), grant_type: "authorization_code", code_verifier: saved.v }),
    });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.access_token) { console.error("[google] token exchange failed", tokenRes.status, tokens.error || ""); return fail("failed"); }
    const infoRes = await fetch(GOOGLE_USERINFO_URL, { headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(10_000) });
    profile = await infoRes.json().catch(() => null);
    if (!infoRes.ok || !profile?.sub || !profile.email) return fail("noemail");
  } catch (err) {
    console.error("[google] sign-in request failed", err?.name || err);
    return fail("unreachable");
  }
  if (profile.email_verified !== true) return fail("unverified");

  const email = String(profile.email).toLowerCase().slice(0, 254), sub = String(profile.sub).slice(0, 255), now = nowIso();
  let user = await db.prepare("SELECT * FROM users WHERE google_sub = ?").bind(sub).first(), isNew = false;
  if (!user) {
    user = await db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
    if (user) {
      // Google has just proved who owns this address. If the account was opened with it but never confirmed, someone
      // else may have opened it: their password and logins stop working, and the owner continues with Google.
      if (!user.email_verified_at) {
        await db.prepare("UPDATE users SET password_hash = NULL WHERE id = ?").bind(user.id).run();
        await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
      }
      await db.prepare("UPDATE users SET google_sub = ?, updated_at = ? WHERE id = ?").bind(sub, now, user.id).run();
    } else {
      const id = crypto.randomUUID();
      await db.prepare(`INSERT INTO users (id, email, name, google_sub, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, email, str(profile.name, 80) || null, sub, now, now, now).run();
      if (saved.w) await db.prepare(`INSERT INTO sites (id, user_id, hostname, keywords, created_at, last_weekly_at) VALUES (?, ?, ?, '[]', ?, ?)`)
        .bind(crypto.randomUUID(), id, saved.w, now, now).run();
      user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
      isNew = true;
    }
  }
  if (user.status !== "active") return fail("disabled");
  await markVerified(db, user.id); // also applies any payment made with this email before the account existed

  const next = isNew
    ? (saved.p ? `/signup?plan=${saved.p}&joined=google` : "/dashboard?welcome=google")
    : (saved.p ? `/signup?plan=${saved.p}` : saved.n || "/dashboard");
  return redirectTo(next, [await createSession(db, request, user.id), clear]);
}

async function verifyMagicLink({ request, db }) {
  const body = await readJson(request);
  const userId = await consumeAuthToken(db, body.token, "magic");
  if (!userId) throw new HttpError(400, "This link has expired or was already used. Log in with your password, or use “Forgot password?” below.");
  await markVerified(db, userId);
  return json({ ok: true }, 200, { "set-cookie": await createSession(db, request, userId) });
}

async function forgotPassword(c) {
  const body = await readJson(c.request);
  const email = str(body.email, 254).toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address.");
  await rateLimit(c.db, `forgot:${email}`, 5, 3600);
  await rateLimit(c.db, `forgot-ip:${clientIp(c.request)}`, 20, 3600);
  const user = await c.db.prepare("SELECT id, email FROM users WHERE email = ? AND status = 'active'").bind(email).first();
  if (user) {
    const token = await createAuthToken(c.db, user.id, "reset", 60);
    const link = `${siteOrigin(c.request, c.env)}/reset?token=${encodeURIComponent(token)}`;
    await sendEmail(user.email, "Reset your HeyRanks password",
      simpleEmail("Reset your password", "Click below to choose a new password. The link works once and expires in 1 hour. If you didn't ask for this, ignore this email.", "Choose a new password →", link), c.env);
  }
  return json({ ok: true });
}

async function resetPassword({ request, db }) {
  const body = await readJson(request);
  checkPasswordRules(body.password); // before the link is used up
  const owner = await db.prepare("SELECT u.email FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ? AND t.purpose = 'reset'")
    .bind(await sha256(str(body.token, 100))).first();
  const password = checkPasswordRules(body.password, owner?.email);
  const userId = await consumeAuthToken(db, body.token, "reset");
  if (!userId) throw new HttpError(400, "This reset link has expired or was already used. Request a new one.");
  await db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").bind(await hashPassword(password), nowIso(), userId).run();
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run(); // log out everywhere else
  await markVerified(db, userId);
  return json({ ok: true }, 200, { "set-cookie": await createSession(db, request, userId) });
}

// ─── me ───────────────────────────────────────────────────────────────────────

// Most visitors have no account, so this answers 200 with no user instead of an error in their browser console.
async function whoIsLoggedIn({ request, db }) {
  const user = await getUser(db, request);
  return json({ user: user ? { name: user.name, email: user.email } : null });
}

async function getMe({ request, db, env }) {
  const user = await requireUser(db, request);
  return json({ user: presentUser(user, env) });
}

async function updateMe({ request, db, env }) {
  const user = await requireUser(db, request);
  const body = await readJson(request);
  const typed = str(body.whatsapp, 24);
  const whatsapp = typed ? whatsappE164(typed) : null;
  if (typed && !whatsapp) throw new HttpError(400, "Enter the WhatsApp number with country code, e.g. +91 98765 43210.");
  if (body.whatsapp_weekly === true && !whatsapp) throw new HttpError(400, "Enter your WhatsApp number to get the weekly summary there.");
  // Consent is per number: a new number needs the box ticked again.
  const optIn = whatsapp && body.whatsapp_weekly === true
    ? (user.whatsapp_weekly_at && user.whatsapp === whatsapp ? user.whatsapp_weekly_at : nowIso()) : null;
  await db.prepare("UPDATE users SET name = ?, company = ?, whatsapp = ?, whatsapp_weekly_at = ?, updated_at = ? WHERE id = ?")
    .bind(str(body.name, 80) || null, str(body.company, 120) || null, whatsapp || null, optIn, nowIso(), user.id).run();
  return json({ user: presentUser(await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first(), env) });
}

async function changePassword({ request, db }) {
  const user = await requireUser(db, request);
  const body = await readJson(request);
  await rateLimit(db, `pw:${user.id}`, 10, 3600);
  if (user.password_hash && !(await verifyPassword(body.current, user.password_hash)))
    throw new HttpError(400, "Your current password is wrong.");
  const password = checkPasswordRules(body.password, user.email);
  await db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").bind(await hashPassword(password), nowIso(), user.id).run();
  await db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(user.id, user.session_id).run();
  return json({ ok: true });
}

/** The name and logo on a white-label partner's PDF reports. `enabled`: an admin has switched it on for this account. */
async function getBrand({ request, db }) {
  const user = await requireUser(db, request);
  const b = await db.prepare("SELECT name, logo FROM agency_brands WHERE user_id = ?").bind(user.id).first();
  return json({ enabled: !!b, name: b?.name || "", logo: b?.logo || null });
}

const LOGO_MAX = 200_000;
async function saveBrand({ request, db }) {
  const user = await requireUser(db, request);
  const body = await readJson(request, LOGO_MAX + 2000);
  const name = str(body.name, 61), logo = body.logo || null;
  if (name.length < 2 || name.length > 60) throw new HttpError(400, "Please enter your agency's name, 2 to 60 characters.");
  // The page turns any picture into a JPEG; it goes into the PDF without being decoded here.
  if (logo && (typeof logo !== "string" || logo.length > LOGO_MAX || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(logo))) throw new HttpError(400, "That logo can't be used. Please choose another picture.");
  const { meta } = await db.prepare("UPDATE agency_brands SET name = ?, logo = ?, updated_at = ? WHERE user_id = ?").bind(name, logo, nowIso(), user.id).run();
  if (!meta?.changes) throw new HttpError(403, "Your own branding isn't switched on for this account. Email info@heyranks.com.");
  return json({ enabled: true, name, logo });
}

async function deleteMe({ request, db }) {
  const user = await requireUser(db, request);
  const body = await readJson(request);
  if (str(body.confirm, 254).toLowerCase() !== user.email) throw new HttpError(400, "Type your email address to confirm.");
  if (isCeo(user)) throw new HttpError(400, "You are the CEO of this HeyRanks. Hand the role over in Admin, Team, before you delete your account.");
  await db.prepare("DELETE FROM audit_pages WHERE audit_id IN (SELECT id FROM audits WHERE user_id = ?)").bind(user.id).run();
  await db.prepare("DELETE FROM finding_status WHERE site_id IN (SELECT id FROM sites WHERE user_id = ?)").bind(user.id).run();
  await db.prepare("DELETE FROM uptime_checks WHERE site_id IN (SELECT id FROM sites WHERE user_id = ?)").bind(user.id).run();
  await db.prepare("UPDATE usage_events SET user_id = NULL, site_id = NULL WHERE user_id = ?").bind(user.id).run(); // costs kept, anonymised
  for (const t of ["findings", "audits", "competitors", "reports", "scans", "sites", "sessions", "auth_tokens", "agency_brands"])
    await db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(user.id).run();
  await db.prepare("UPDATE payments SET user_id = NULL WHERE user_id = ?").bind(user.id).run(); // kept for accounting
  await db.prepare("DELETE FROM leads WHERE email = ?").bind(user.email).run();
  await db.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
  return json({ ok: true }, 200, { "set-cookie": await destroySession(db, request) });
}

// ─── sites ────────────────────────────────────────────────────────────────────

async function listSites({ request, db }) {
  const user = await requireUser(db, request);
  const { results } = await db.prepare(`
    SELECT s.id, s.hostname, s.keywords, s.status, s.created_at, s.last_scan_at,
      (SELECT score FROM scans WHERE site_id = s.id ORDER BY created_at DESC LIMIT 1) AS score,
      (SELECT COUNT(*) FROM scans WHERE site_id = s.id) AS scans_count
    FROM sites s WHERE s.user_id = ? AND s.status != 'removed' ORDER BY s.created_at`).bind(user.id).all();
  const { results: removed } = await db.prepare(`SELECT id, hostname, removed_at FROM sites
    WHERE user_id = ? AND status = 'removed' ORDER BY removed_at DESC LIMIT 10`).bind(user.id).all();
  return json({ sites: results.map(s => ({ ...s, keywords: parseJson(s.keywords, []) })), removed, change: await changeInfo(db, user) });
}

// Paid plans cover a set number of websites. A paying customer can change to a different website up to twice in any
// 30 days (a change, plus room to fix a typo or change their mind), so one pass can't audit site after site. Putting
// back a website that was removed is always allowed and brings back its history. Free accounts and admins change freely.
const CHANGE_DAYS = 30, CHANGES = 2;

/** How many website changes this customer has left in the current 30 days, and when the next one frees up. */
async function changeInfo(db, user) {
  const since = new Date(Date.now() - CHANGE_DAYS * DAY).toISOString();
  const { results } = await db.prepare("SELECT created_at FROM sites WHERE user_id = ? AND added_paid = 1 AND created_at > ? ORDER BY created_at")
    .bind(user.id, since).all();
  const left = Math.max(0, CHANGES - results.length);
  const next = left ? null : new Date(Date.parse(results[results.length - CHANGES].created_at) + CHANGE_DAYS * DAY).toISOString();
  return { days: CHANGE_DAYS, per_period: CHANGES, left, next_change_at: next };
}
const fmtDay = iso => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Adds a website for a user, or puts back one they removed. `replacing` (a site row) is removed in the same step,
 * which is how "Change website" works. Throws HttpError with a plain explanation when it isn't allowed.
 */
async function placeSite(db, env, user, website, keywords, replacing = null) {
  const admin = isAdmin(user, env);
  const paid = !admin && effectivePlan(user) !== "free";
  const plan = admin ? ADMIN_LIMITS : planLimits(user);
  let hostname;
  try { hostname = normalize(website).hostname; } catch (e) { throw new HttpError(400, e.message); }
  if (replacing && replacing.hostname === hostname) throw new HttpError(400, "That's the website you already have.");
  const same = await db.prepare("SELECT * FROM sites WHERE user_id = ? AND hostname = ?").bind(user.id, hostname).first();
  if (same && same.status !== "removed") throw new HttpError(409, "You're already tracking that site.");
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM sites WHERE user_id = ? AND status != 'removed' AND id != ?")
    .bind(user.id, replacing?.id || "").first();
  if (n >= plan.sites) throw new HttpError(403, `Your plan covers ${plan.sites} website${plan.sites > 1 ? "s" : ""}. Use "Change website" to switch: the old one's scores and reports are kept, and you can switch back any time.`);

  // A website the account has never had, on a paid plan, in place of an earlier one: limited (a customer's very
  // first website, and putting back a removed one, are always fine).
  const { ever } = await db.prepare("SELECT COUNT(*) AS ever FROM sites WHERE user_id = ?").bind(user.id).first();
  const counts = !same && paid && (!!replacing || ever >= plan.sites);
  if (counts) {
    const info = await changeInfo(db, user);
    if (!info.left) {
      const back = replacing?.hostname || (await db.prepare("SELECT hostname FROM sites WHERE user_id = ? AND status = 'removed' ORDER BY removed_at DESC LIMIT 1").bind(user.id).first())?.hostname;
      throw new HttpError(403, `You can change to a different website ${CHANGES} times in ${CHANGE_DAYS} days, and you've used both. ` +
        `The next change is possible on ${fmtDay(info.next_change_at)}.${back ? ` You can switch back to ${back} any time.` : ""} If something's wrong, email us and we'll sort it out.`);
    }
  }

  const now = nowIso();
  if (replacing) await db.prepare("UPDATE sites SET status = 'removed', removed_at = ? WHERE id = ?").bind(now, replacing.id).run();
  if (same) {
    await db.prepare("UPDATE sites SET status = 'active', removed_at = NULL WHERE id = ?").bind(same.id).run();
    return { id: same.id, hostname, restored: true };
  }
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO sites (id, user_id, hostname, keywords, created_at, last_weekly_at, added_paid) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, user.id, hostname, JSON.stringify(parseKeywords(keywords)), now, now, counts ? 1 : null).run();
  return { id, hostname, restored: false };
}

/** "Change website": swap a site for another in one step (POST {website}). */
async function changeSite({ request, db, env, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const body = await readJson(request);
  const placed = await placeSite(db, env, user, body.website, body.keywords ?? parseJson(site.keywords, []), site);
  return json({ site: placed, change: await changeInfo(db, user) });
}

async function addSite({ request, db, env }) {
  const user = await requireUser(db, request);
  const body = await readJson(request);
  const site = await placeSite(db, env, user, body.website, body.keywords);
  return json({ site }, 201);
}

/** Issues with their copy-paste code: all of them on a paid plan, the 3 most important ones (the rest `locked`) on a free one. */
function withSnippets(issues, full, code) {
  const open = full ? null : freeFixes(issues);
  return issues.map(i => (!open || open.has(i.id) ? { ...i, snippet: code(i) } : { ...i, locked: true }));
}

/** Site + its latest scan with copy-paste fixes. Shared by GET and the rescan response. */
async function siteDetail(db, site, full) {
  const [{ results: recent }, { n }, auditRow, { results: aiAudits }] = await Promise.all([
    db.prepare("SELECT * FROM scans WHERE site_id = ? ORDER BY created_at DESC LIMIT 2").bind(site.id).all(),
    db.prepare("SELECT COUNT(*) AS n FROM scans WHERE site_id = ?").bind(site.id).first(),
    db.prepare(`SELECT id, kind, status, stage, score, coverage, pages_crawled, page_limit, summary, created_at, started_at, updated_at, finished_at, error, note
      FROM audits WHERE site_id = ? ORDER BY created_at DESC LIMIT 1`).bind(site.id).first(),
    // Only the score, not the modules blob: this runs on every dashboard load and on each poll during an audit.
    db.prepare(`SELECT finished_at, CASE WHEN json_valid(modules) THEN json_extract(modules, '$.ai_visibility.data.score') END AS ai_score FROM audits
      WHERE site_id = ? AND status = 'complete' ORDER BY finished_at DESC LIMIT 12`).bind(site.id).all(),
  ]);
  const [latest, prev] = recent;
  const details = latest ? parseJson(latest.details ?? "null", null) : null;
  const findingsById = new Map((details?.findings || []).map(f => [f.check_id, f]));
  // A score from the older scoring method isn't comparable, so no "since last scan" change is shown across it.
  const version = s => parseJson(s?.details ?? "null", null)?.score_version ?? 1;
  const comparable = prev && version(prev) === version(latest);
  const audit = auditRow;
  const auditSummary = audit ? parseJson(audit.summary, {}) : null;
  const ai_history = aiAudits
    .filter(a => a.ai_score !== null && a.ai_score !== undefined)
    .map(a => ({ at: a.finished_at, score: Number(a.ai_score) }))
    .reverse();
  return {
    site: { id: site.id, hostname: site.hostname, keywords: parseJson(site.keywords, []), status: site.status,
      created_at: site.created_at, last_scan_at: site.last_scan_at, scans_count: n,
      brand: site.brand || null, market: site.market || null, ai_questions: parseJson(site.ai_questions, []), gbp_place_id: site.gbp_place_id || null },
    latest: latest ? {
      score: latest.score, prev_score: comparable ? prev.score : null, score_method_changed: !!prev && !comparable,
      speed: latest.speed, at: latest.created_at,
      checks: latest.checks_count, passed: parseJson(latest.passed, []),
      issues: withSnippets(parseJson(latest.issues, []), full, i => codeSnippet(i, site.hostname, findingsById.get(i.id))),
      details,
    } : null,
    audit: audit ? { id: audit.id, kind: audit.kind, status: audit.status, stage: audit.stage, score: audit.score, coverage: audit.coverage,
      pages_crawled: audit.pages_crawled, page_limit: audit.page_limit, created_at: audit.created_at, finished_at: audit.finished_at, error: audit.error,
      started_at: audit.started_at, updated_at: audit.updated_at, note: audit.note ?? null, now: nowIso(),
      blocked: auditSummary?.blocked || null, counts: auditSummary?.counts || null, diff: auditSummary?.diff ? { new: auditSummary.diff.new.length, resolved: auditSummary.diff.resolved.length } : null } : null,
    ai_history,
  };
}

async function getSite({ request, db, env, params }) {
  const user = await requireUser(db, request);
  return json(await siteDetail(db, await ownedSite(db, user, params[0]), unmetered(user, env)));
}

async function updateSite({ request, db, env, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const body = await readJson(request);
  const keywords = body.keywords !== undefined ? JSON.stringify(parseKeywords(body.keywords)) : site.keywords;
  const status = body.status === "paused" || body.status === "active" ? body.status : site.status;
  const brand = body.brand !== undefined ? str(body.brand, 80) || null : site.brand;
  if (body.market !== undefined && body.market !== null && body.market !== "" && !MARKETS[body.market]) throw new HttpError(400, "Choose a country from the list.");
  const market = body.market !== undefined ? body.market || null : site.market;
  const questions = body.ai_questions !== undefined ? JSON.stringify(parseQuestions(body.ai_questions)) : site.ai_questions;
  let gbpPlaceId = site.gbp_place_id || null;
  if (body.gbp_place_id !== undefined) {
    const v = str(body.gbp_place_id, 300);
    if (v && !isPlaceId(v)) throw new HttpError(400, "That doesn't look like a Google Place ID. It starts with ChIJ and has no spaces. Leave it empty and we'll find your listing ourselves.");
    gbpPlaceId = v || null;
  }
  await db.prepare("UPDATE sites SET keywords = ?, status = ?, brand = ?, market = ?, ai_questions = ?, gbp_place_id = ? WHERE id = ?")
    .bind(keywords, status, brand, market, questions, gbpPlaceId, site.id).run();
  return json(await siteDetail(db, { ...site, keywords, status, brand, market, ai_questions: questions, gbp_place_id: gbpPlaceId }, unmetered(user, env)));
}

/** Up to 5 questions customers might ask an AI assistant, 8–200 characters each. */
function parseQuestions(input) {
  const list = Array.isArray(input) ? input : String(input || "").split("\n");
  return list.map(q => str(q, 200)).filter(q => q.length >= 8).slice(0, 5);
}

async function deleteSite({ request, db, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  // Kept, not deleted: adding the same website again brings back its scores and reports. Deleting the account
  // removes everything.
  await db.prepare("UPDATE sites SET status = 'removed', removed_at = ? WHERE id = ?").bind(nowIso(), site.id).run();
  return json({ ok: true });
}

async function rescanSite({ request, db, env, ctx, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const plan = featurePlan(user, env);
  if (!unmetered(user, env)) {
    const used = await accountLimit(db, user) || await siteLimit(db, site.hostname);
    if (used) throw new HttpError(429, used);
  }
  if (!noLimits(user, env)) await limitUnlessAdmin(user, env, db, `rescan:${user.id}`, planLimits(user).rescansPerDay, 86400,
    `You've used today's ${planLimits(user).rescansPerDay} rescans. Your scores update automatically every Monday on paid plans.`);

  const scan = await withScanSlot(() => runScan(site.hostname, env));
  if (scan.unreachable) throw new HttpError(422, scan.message);
  const { n: userScans } = await db.prepare("SELECT COUNT(*) AS n FROM scans WHERE user_id = ?").bind(user.id).first();
  const { n: siteScans } = await db.prepare("SELECT COUNT(*) AS n FROM scans WHERE site_id = ?").bind(site.id).first();
  // Paid plans get a two-sentence AI summary (within the customer's monthly AI budget).
  if (plan !== "free") {
    const summary = await generateAiSummary(db, env, site, scan).catch(() => null);
    if (summary) scan.details.aiSummary = summary;
  }
  await saveScan(db, site, scan, siteScans ? "manual" : "first");

  if (!userScans) {
    const mail = sendEmail(user.email, `Welcome to HeyRanks — your site scores ${scan.score}/100`,
      welcomeEmail({ email: user.email, website: site.hostname, keywords: site.keywords, paid: plan !== "free" }, scan), env)
      .catch(err => console.error("[welcome] email failed", err));
    ctx?.waitUntil ? ctx.waitUntil(mail) : await mail;
    // The welcome email covers day 0 of the follow-up series for free accounts.
    if (plan === "free") await enrollLead(db, { email: user.email, source: "signup", hostname: site.hostname })
      .catch(err => console.error("[leads] enroll failed", err.message));
  }
  return json(await siteDetail(db, site, unmetered(user, env)));
}

// ─── full-site audits ─────────────────────────────────────────────────────────

const AUDITS_PER_SITE_PER_DAY = 3;
const AUDITS_PER_USER_PER_MONTH = 20;
const RECHECKS_PER_DAY = 40;
const MAX_COMPETITORS = 5;

/**
 * Starts (or resumes) work on an audit in the background, within the platform's function time limit.
 * A run that ends with work left asks for its own continuation in a fresh function run (see audit.js).
 */
function kickAudit(c, auditId) {
  const job = runAudit(c.db, c.env, auditId, { budgetMs: c.opts?.auditBudgetMs ?? 240_000, scan: c.opts?.scan })
    .then(r => (r.status === "running" && !c.opts?.noContinuation ? requestContinuation(c.env, auditId)
      : r.status === "complete" ? auditFinished(c.env, auditId, { scan: c.opts?.scan }) : null))
    .catch(err => console.error(`[audit] background run of ${auditId} failed:`, err));
  if (c.ctx?.waitUntil) c.ctx.waitUntil(job);
  return job;
}

const STAGE_LABELS = { collect: "Checking site-wide settings, DNS and speed", crawl: "Crawling pages", links: "Checking links",
  modules: "Gathering competitor, keyword, backlink and AI-visibility data", analyze: "Analysing and writing your plan", complete: "Done" };

function auditMeta(a) {
  return {
    id: a.id, site_id: a.site_id, hostname: a.hostname, kind: a.kind, status: a.status, stage: a.stage, stage_label: STAGE_LABELS[a.stage] || null,
    page_limit: a.page_limit, pages_crawled: a.pages_crawled, pages_queued: a.pages_queued, score: a.score, coverage: a.coverage,
    created_at: a.created_at, started_at: a.started_at, finished_at: a.finished_at, error: a.error,
    // note: what a running audit is doing right now; updated_at + now: when it last reported progress, by the server's clock.
    note: a.note ?? null, updated_at: a.updated_at ?? null, now: nowIso(),
  };
}

async function createAudit(c) {
  const { request, db, env, params } = c;
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  if (featurePlan(user, env) === "free") throw new HttpError(403, "Full-site audits are part of the 180-Day Pass. Upgrade to audit up to 50 pages with a 26-week growth plan.");
  const active = await db.prepare("SELECT * FROM audits WHERE site_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1").bind(site.id).first();
  if (active) {
    if (auditIsStale(active)) kickAudit(c, active.id);
    return json({ audit: auditMeta({ ...active, hostname: site.hostname }), reused: true });
  }
  await limitUnlessAdmin(user, env, db, `audit:${site.id}`, AUDITS_PER_SITE_PER_DAY, 86400, `You've started ${AUDITS_PER_SITE_PER_DAY} audits of this site today. Please try again tomorrow; your weekly audit also runs automatically.`);
  await limitUnlessAdmin(user, env, db, `audit-month:${user.id}`, AUDITS_PER_USER_PER_MONTH * paidSites(user), 30 * 86400, "You've reached this month's audit limit. Your weekly audits still run automatically.");
  const { audit } = await startAudit(db, { site, kind: "premium", pageLimit: PAGE_LIMIT });
  kickAudit(c, audit.id);
  return json({ audit: auditMeta({ ...audit, hostname: site.hostname }) }, 202);
}

async function listAudits({ request, db, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const { results } = await db.prepare(`SELECT id, site_id, kind, status, stage, score, coverage, page_limit, pages_crawled, pages_queued, created_at, started_at, updated_at, finished_at, error, note
    FROM audits WHERE site_id = ? ORDER BY created_at DESC LIMIT 30`).bind(site.id).all();
  return json({ audits: results.map(a => auditMeta({ ...a, hostname: site.hostname })) });
}

/** Machine route: a finished run asks for the next one. Signed with HMAC(CRON_SECRET or ADMIN_SECRET) over the audit id. */
async function continueAuditRoute(c) {
  const { request, db, env, params } = c;
  const expected = await continuationToken(env, params[0]);
  if (!expected || !safeEqual(request.headers.get("x-audit-token") || "", expected)) throw new HttpError(401, "Unauthorized");
  const a = await db.prepare("SELECT id, status, lease_until FROM audits WHERE id = ?").bind(params[0]).first();
  if (!a) throw new HttpError(404, "Audit not found.");
  const started = auditIsStale(a);
  if (started) kickAudit(c, a.id);
  return json({ ok: true, started }, 202);
}

async function cancelAuditRoute({ request, db, params }) {
  const user = await requireUser(db, request);
  const a = await db.prepare("SELECT id FROM audits WHERE id = ? AND user_id = ?").bind(params[0], user.id).first();
  if (!a) throw new HttpError(404, "Audit not found.");
  await cancelAudit(db, a.id);
  return json({ ok: true });
}

/** Which data sources are switched on. Setting names (env vars) and which AI we use are only shown to admins. */
function integrations(env, admin = false) {
  const out = {
    pagespeed: { configured: !!env.PSI_KEY },
    dataforseo: { configured: dfsConfigured(env) },
    ai_visibility: AI_PROVIDERS.filter(p => admin || p.configured(env)).map(p => ({ id: admin ? p.id : publicEngine(p.id), label: admin ? p.label : publicLabel(p.label), configured: p.configured(env) })),
    analysts: { configured: !!env.ANTHROPIC_API_KEY, ...(admin && env.ANTHROPIC_API_KEY && { model: claudeModel(env) }) },
    gbp: { configured: gbpConfigured(env) },
  };
  if (admin) {
    out.pagespeed.needs = "PSI_KEY (without it, Google's shared quota may refuse requests)";
    out.dataforseo.needs = "DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD";
    AI_PROVIDERS.forEach((p, k) => { out.ai_visibility[k].needs = p.needs; });
    out.analysts.needs = "ANTHROPIC_API_KEY";
    out.gbp.needs = "GOOGLE_PLACES_API_KEY (or GOOGLE_API_KEY) with Places API (New) enabled";
  }
  return out;
}

const METHODOLOGY = {
  rules: [
    "Every check is pass (full credit), warn (partial credit, usually half), fail (no credit), or not measured. Checks that couldn't be measured are left out of every score; they never count as failures.",
    "Page-level and link checks earn credit in proportion to the share of pages or links that pass, so one bad page out of fifty costs little.",
    "A category's score is the points earned divided by the points possible among its measured checks. The overall Website Growth Health Score weights the categories as listed.",
    "If any critical issue is found, the overall score is capped at 59, so a good average can't hide a serious problem.",
    "Each underlying problem is scored once, in one category.",
    "Domain expiry is an operational alert: it doesn't change any category score, but a domain within 14 days of expiring is a critical issue and caps the overall score like any other. Keyword, competitor, backlink and AI-visibility data come from outside providers and are shown separately; they never change the health score.",
  ],
  limitations: [
    "We read each page's HTML and don't run JavaScript. Content added only by JavaScript may be missed (pages where this seems likely are flagged).",
    "The crawl covers up to 50 pages, starting from the homepage links and the sitemap. Larger sites are sampled, and orphan-page detection only runs when every discovered link was followed.",
    "Automated accessibility checks (Lighthouse) find only some accessibility problems; a manual review is still needed.",
    "DKIM can only be confirmed for selectors we know; not finding one doesn't prove DKIM is missing.",
    "Conversion checks read text and links, not images or visual design.",
    "AI-visibility answers are from the time we asked. AI apps (with web search, memory and personalisation) can answer differently, and answers change over time. The sample is small.",
    "Security checks look at publicly visible configuration. A missing header is a configuration gap, not a confirmed vulnerability. No intrusive testing is done.",
  ],
};

// A finding quotes the website, so only what we wrote ourselves is changed.
const hideFinding = f => ({ ...f, ...(f.evidence?.source && { evidence: { ...f.evidence, source: publicText(f.evidence.source) } }) });

async function getAudit(c) {
  const { request, db, env, params } = c;
  const user = await requireUser(db, request);
  const a = await db.prepare(`SELECT a.*, s.hostname, s.keywords AS site_keywords, s.brand, s.market, s.ai_questions, s.gbp_place_id FROM audits a JOIN sites s ON s.id = a.site_id
    WHERE a.id = ? AND a.user_id = ?`).bind(params[0], user.id).first();
  if (!a) throw new HttpError(404, "Audit not found.");
  if (auditIsStale(a)) kickAudit(c, a.id); // resume an audit an earlier run didn't finish
  const meta = auditMeta(a);
  if (a.status !== "complete") return json({ audit: meta });

  const summary = parseJson(a.summary, {});
  const modules = parseJson(a.modules, {});
  const state = parseJson(a.state, null);
  const ctxF = { host: a.hostname, org: organizationalDomain(a.hostname) || a.hostname, origin: state?.collected?.origin || `https://${a.hostname}` };
  const [{ results: rows }, { results: statuses }, { results: history }, { results: comps }] = await Promise.all([
    db.prepare("SELECT * FROM findings WHERE audit_id = ?").bind(a.id).all(),
    db.prepare("SELECT fingerprint, status, note, verified_at, verified_result FROM finding_status WHERE site_id = ?").bind(a.site_id).all(),
    db.prepare("SELECT id, score, coverage, finished_at, kind FROM audits WHERE site_id = ? AND status = 'complete' AND (id = ? OR json_extract(summary, '$.blocked') IS NULL) ORDER BY finished_at DESC LIMIT 12").bind(a.site_id, a.id).all(),
    db.prepare("SELECT id, hostname, created_at FROM competitors WHERE site_id = ? ORDER BY created_at").bind(a.site_id).all(),
  ]);
  const statusBy = new Map(statuses.map(s => [s.fingerprint, s]));
  const findings = rows.map(r => {
    const d = parseJson(r.data, {}), s = statusBy.get(r.fingerprint);
    return presentFinding({ id: r.id, fingerprint: r.fingerprint, check_id: r.check_id, category: r.category, severity: r.severity, title: r.title, subject: r.subject, ...d,
      progress: s?.status || "open", note: s?.note || null, verified_at: s?.verified_at || null, verified: parseJson(s?.verified_result, null) }, ctxF);
  }).sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity]);
  for (const w of summary.roadmap || []) for (const t of w.tasks) t.progress = statusBy.get(t.fingerprint)?.status || "open";

  // Crawled pages (kept 45 days; always for the site's latest audit).
  let pages = null;
  if (state?.collected) {
    const { results: pr } = await db.prepare("SELECT url, status_code, final_url, redirects, data, state FROM audit_pages WHERE audit_id = ? AND state = 'done' ORDER BY priority, rowid").bind(a.id).all();
    if (pr.length) {
      const loaded = pr.map(r => { const d = parseJson(r.data, {}); return { url: r.url, status: r.status_code, final_url: r.final_url || r.url, redirects: r.redirects || 0, chain: d.chain || [], headers: d.headers || {}, page: d.page }; });
      const recs = auditData(state.collected, loaded, state, modules).pages;
      const perUrl = new Map();
      for (const f of findings) for (const i of f.items || []) if (i.url) perUrl.set(i.url, (perUrl.get(i.url) || 0) + 1);
      pages = recs.map(r => ({ url: r.final_url, status: r.status, depth: r.depth === 99 ? null : r.depth, redirects: r.redirects,
        title: r.page?.title ?? null, words: r.page?.words ?? null, noindex: !!r.page?.noindex, canonical: r.page?.canonical ?? null,
        h1: r.page?.h1.length ?? null, description_length: r.page?.description?.length ?? null, issues: perUrl.get(r.final_url) || 0 }));
    }
  }

  // What was measured about the site as a whole (records, headers, certificate), for the Security / Email sections.
  const col = state?.collected;
  const facts = col ? {
    email: col.email ? { domain: col.email.domain, host: col.email.host, spf: col.email.spf.records, spf_lookups: col.email.spf.lookups,
      dmarc: col.email.dmarc.records, dmarc_domain: col.email.dmarc.domain, mx: col.email.mx.records.map(m => `${m.priority} ${m.host}`),
      dmarc_host_record: col.email.dmarc.host_record || null, dmarc_host_domain: col.email.dmarc.host_domain || null, spf_subdomains: col.email.spf.subdomains || [],
      provider: col.email.provider, senders: col.email.senders, dkim_found: col.email.dkim.selectors_found, dkim_probed: col.email.dkim.selectors_probed } : null,
    domain: col.rdap ? { registrar: col.rdap.registrar, created: col.rdap.created, expires: col.rdap.expires, days_left: col.rdap.days_left, nameservers: col.rdap.nameservers, status: col.rdap.status } : null,
    tls: col.tls, dnssec: col.dnssec, headers: col.home_headers || null,
    robots: { found: col.robots.found, sitemaps: col.robots.parsed?.sitemaps || [] },
    sitemap: { files: col.sitemap.files, urls: col.sitemap.urls.length }, llms: col.llms,
    http_redirect: col.httpRedirect,
  } : null;

  return json({
    audit: meta,
    categories: parseJson(a.scores, {}),
    summary: hideAi({ ...summary, cost_usd: undefined }),
    findings: findings.map(hideFinding), modules: hideAi(modules), pages, facts,
    rankings: rankings(modules, parseJson(a.site_keywords, [])),
    history: history.reverse(),
    settings: { keywords: parseJson(a.site_keywords, []), brand: a.brand || null, market: a.market || null, ai_questions: parseJson(a.ai_questions, []), gbp_place_id: a.gbp_place_id || null,
      competitors: comps, markets: Object.entries(MARKETS).map(([code, m]) => ({ code, label: m.label })) },
    category_meta: Object.entries(CATEGORIES).map(([id, cat]) => ({ id, label: cat.label, weight: cat.weight, market: !!cat.market })),
    methodology: METHODOLOGY,
    integrations: integrations(env, isAdmin(user, env)),
  });
}

async function latestFinding(db, siteId, fingerprint) {
  return db.prepare(`SELECT f.* FROM findings f JOIN audits a ON a.id = f.audit_id WHERE f.site_id = ? AND f.fingerprint = ? AND a.status = 'complete'
    ORDER BY a.finished_at DESC LIMIT 1`).bind(siteId, fingerprint).first();
}

async function setFindingStatus({ request, db, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const body = await readJson(request);
  const fingerprint = str(body.fingerprint, 400);
  if (!["open", "done", "ignored"].includes(body.status)) throw new HttpError(400, "Status must be open, done or ignored.");
  if (!fingerprint || !(await latestFinding(db, site.id, fingerprint))) throw new HttpError(404, "Finding not found.");
  await db.prepare(`INSERT INTO finding_status (site_id, fingerprint, status, note, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (site_id, fingerprint) DO UPDATE SET status = excluded.status, note = COALESCE(excluded.note, finding_status.note), updated_at = excluded.updated_at`)
    .bind(site.id, fingerprint, body.status, body.note !== undefined ? str(body.note, 500) || null : null, nowIso()).run();
  return json({ ok: true, fingerprint, status: body.status });
}

async function recheck({ request, db, env, params, opts }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  if (featurePlan(user, env) === "free") throw new HttpError(403, "Re-checking fixes is part of the 180-Day Pass.");
  const body = await readJson(request);
  const row = await latestFinding(db, site.id, str(body.fingerprint, 400));
  if (!row) throw new HttpError(404, "Finding not found.");
  await limitUnlessAdmin(user, env, db, `recheck:${user.id}`, RECHECKS_PER_DAY * paidSites(user), 86400, "You've used today's re-checks. Your next audit will re-check everything.");
  const d = parseJson(row.data, {});
  const result = await withScanSlot(() => recheckFinding(env, site, { check_id: row.check_id, category: row.category, items: d.items, data: d.data }, opts?.scan));
  if (result.supported) {
    await db.prepare(`INSERT INTO finding_status (site_id, fingerprint, status, verified_at, verified_result, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (site_id, fingerprint) DO UPDATE SET status = CASE WHEN ? THEN 'done' ELSE finding_status.status END,
        verified_at = excluded.verified_at, verified_result = excluded.verified_result, updated_at = excluded.updated_at`)
      .bind(site.id, row.fingerprint, result.passing ? "done" : "open", result.at, JSON.stringify(result), result.at, result.passing ? 1 : 0).run();
  }
  return json({ fingerprint: row.fingerprint, ...result });
}

async function listCompetitors({ request, db, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const { results } = await db.prepare("SELECT id, hostname, source, created_at FROM competitors WHERE site_id = ? ORDER BY created_at").bind(site.id).all();
  const last = await db.prepare("SELECT modules FROM audits WHERE site_id = ? AND status = 'complete' ORDER BY finished_at DESC LIMIT 1").bind(site.id).first();
  const suggestions = (parseJson(last?.modules, {}).competitors?.suggestions || []).filter(s => !results.some(r => r.hostname === s.domain));
  return json({ competitors: results, suggestions, limit: MAX_COMPETITORS });
}

async function addCompetitor({ request, db, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const body = await readJson(request);
  let host;
  try { host = normalize(body.website).hostname; } catch (e) { throw new HttpError(400, e.message); }
  if ((organizationalDomain(host) || host) === (organizationalDomain(site.hostname) || site.hostname)) throw new HttpError(400, "That's your own site.");
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM competitors WHERE site_id = ?").bind(site.id).first();
  if (n >= MAX_COMPETITORS) throw new HttpError(400, `You can track up to ${MAX_COMPETITORS} competitors. Remove one first.`);
  const res = await db.prepare("INSERT OR IGNORE INTO competitors (id, site_id, user_id, hostname, source, created_at) VALUES (?, ?, ?, ?, 'manual', ?)")
    .bind(crypto.randomUUID(), site.id, user.id, host, nowIso()).run();
  if (!res.meta?.changes) throw new HttpError(409, "You're already tracking that competitor.");
  return listCompetitors({ request, db, params });
}

async function removeCompetitor({ request, db, params }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  await db.prepare("DELETE FROM competitors WHERE id = ? AND site_id = ?").bind(params[1], site.id).run();
  return listCompetitors({ request, db, params });
}

async function getJourney({ request, db, env, params }) {
  const user = await requireUser(db, request);
  // Admins see every paid part of the dashboard (as on a plan with no end date).
  const viewer = isAdmin(user, env) ? { ...user, plan: "lifetime" } : user;
  const site = await ownedSite(db, user, params[0]), journey = await loadJourney(db, viewer, site, Date.now(), unmetered(user, env));
  // The daily job works from the account's real plan, so an admin without one gets no automatic weekly report: don't announce it.
  const weekly = weeklyStatus(user, site);
  if (weekly.state === "free" && viewer !== user) weekly.state = "admin_no_plan";
  const isNextAudit = f => f.state === "next" && f.kind === "audit";
  journey.feed = weekly.next ? journey.feed.map(f => isNextAudit(f) && weekly.next < f.at ? { ...f, at: weekly.next } : f) : journey.feed.filter(f => !isNextAudit(f));
  return json({ ...journey, weekly });
}

// ─── reports ──────────────────────────────────────────────────────────────────

async function listReports({ request, db, params, url }) {
  const user = await requireUser(db, request);
  const site = await ownedSite(db, user, params[0]);
  const type = url.searchParams.get("type") || "weekly";
  if (!PERIOD_TYPES.includes(type)) throw new HttpError(400, `type must be one of ${PERIOD_TYPES.join(", ")}.`);
  const { results } = await db.prepare(`
    SELECT * FROM reports WHERE site_id = ? AND period_type = ? ORDER BY period_start DESC LIMIT 104`).bind(site.id, type).all();
  const today = nowIso().slice(0, 10);
  return json({ type, reports: results.map(r => presentReport(r, today)) });
}

async function getReport({ request, db, env, params }) {
  const user = await requireUser(db, request);
  const r = await db.prepare(`SELECT r.*, s.hostname FROM reports r JOIN sites s ON s.id = r.site_id
    WHERE r.id = ? AND r.user_id = ?`).bind(params[0], user.id).first();
  if (!r) throw new HttpError(404, "Report not found.");
  const prev = await db.prepare(`SELECT period_start, score_end FROM reports
    WHERE site_id = ? AND period_type = ? AND period_start < ? ORDER BY period_start DESC LIMIT 1`)
    .bind(r.site_id, r.period_type, r.period_start).first();
  const summary = parseJson(r.summary, {});
  summary.open = withSnippets(summary.open || [], unmetered(user, env), i => codeSnippet(i, r.hostname));
  return json({
    report: { ...presentReport(r), hostname: r.hostname, summary },
    previous: prev ? { label: periodLabel(r.period_type, prev.period_start), score_end: prev.score_end } : null,
  });
}

// ─── admin ────────────────────────────────────────────────────────────────────

const ACTIVE_PAID = "(u.plan = 'lifetime' OR (u.plan IN ('180day', 'pro', 'agency') AND u.plan_expires_at > ?))";

async function adminOverview({ request, db, env, url }) {
  await requireAdmin(db, request, env);
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30));
  const demo = url.searchParams.get("demo") === "1";
  const own = ownData(env, url.searchParams.get("own") === "1");
  const noDemoU = `${demo ? "" : "AND u.role != 'demo'"} ${own.notUser("u.id")}`;
  const noDemoP = `${demo ? "" : "AND provider != 'demo'"} ${own.notPayment()}`;
  const now = nowIso();
  const sinceDay = new Date(Date.now() - (days - 1) * DAY).toISOString().slice(0, 10);
  // Revenue is shown in the currency actually charged (Cashfree settles in INR), not the advertised USD price.
  const currency = (env.CURRENCY || CASHFREE_CURRENCY).toUpperCase();

  const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

  const [users, paid, scans, reports, visits, revenue, signupRows, visitRows, revenueRows, pages, planMix] = await Promise.all([
    one(`SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS recent FROM users u WHERE 1=1 ${noDemoU}`, sinceDay),
    one(`SELECT COUNT(*) AS n FROM users u WHERE ${ACTIVE_PAID} ${noDemoU}`, now),
    one(`SELECT COUNT(*) AS n FROM scans sc JOIN users u ON u.id = sc.user_id WHERE sc.created_at >= ? ${noDemoU}`, sinceDay),
    one(`SELECT COUNT(*) AS n FROM reports r JOIN users u ON u.id = r.user_id WHERE r.emailed_at >= ? ${noDemoU}`, sinceDay),
    one(`SELECT COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors FROM ${own.visits} WHERE day >= ?`, sinceDay),
    all(`SELECT currency, SUM(amount) AS total, SUM(CASE WHEN created_at >= ? THEN amount ELSE 0 END) AS recent, COUNT(*) AS n
         FROM payments WHERE status = 'paid' ${noDemoP} GROUP BY currency ORDER BY total DESC`, sinceDay),
    all(`SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS n FROM users u WHERE created_at >= ? ${noDemoU} GROUP BY d`, sinceDay),
    all(`SELECT day AS d, COUNT(DISTINCT visitor) AS n, COUNT(*) AS v FROM ${own.visits} WHERE day >= ? GROUP BY day`, sinceDay),
    all(`SELECT substr(created_at, 1, 10) AS d, SUM(amount) AS n FROM payments
         WHERE status = 'paid' AND currency = ? AND created_at >= ? ${noDemoP} GROUP BY d`, currency, sinceDay),
    all(`SELECT path, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS views FROM ${own.visits} WHERE day >= ?
         GROUP BY path ORDER BY visitors DESC LIMIT 8`, sinceDay),
    all(`SELECT CASE WHEN u.plan = 'lifetime' THEN 'lifetime' WHEN u.plan = '180day' AND u.plan_expires_at > ? THEN '180day' ELSE 'free' END AS plan,
         COUNT(*) AS n FROM users u WHERE 1=1 ${noDemoU} GROUP BY 1`, now),
  ]);

  // One entry per day, zero-filled, oldest first.
  const index = rows => new Map(rows.map(r => [r.d, r]));
  const s = index(signupRows), v = index(visitRows), rv = index(revenueRows);
  const series = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.now() - (days - 1 - i) * DAY).toISOString().slice(0, 10);
    return { day: d, signups: s.get(d)?.n ?? 0, visitors: v.get(d)?.n ?? 0, views: v.get(d)?.v ?? 0, revenue: rv.get(d)?.n ?? 0 };
  });

  // External API spend (AI, keyword/backlink data) and what an average audit costs to produce.
  // Audit health: outcomes over the period, and audits waiting with no worker (nothing has touched them for an hour).
  const [costRows, auditCost, auditStatus, auditStuck, auditProblems] = await Promise.all([
    all(`SELECT provider, COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd FROM usage_events WHERE created_at >= ? GROUP BY provider ORDER BY usd DESC`, sinceDay),
    one(`SELECT COUNT(*) AS n, COALESCE(AVG(cost_usd), 0) AS avg_usd, COALESCE(MAX(cost_usd), 0) AS max_usd FROM audits WHERE status = 'complete' AND finished_at >= ?`, sinceDay),
    all(`SELECT status, COUNT(*) AS n FROM audits a WHERE created_at >= ? ${own.notUser("a.user_id")} GROUP BY status`, sinceDay),
    one(`SELECT COUNT(*) AS n FROM audits WHERE status IN ('queued', 'running') AND updated_at < ?`, new Date(Date.now() - 3600_000).toISOString()),
    // Everyone's, our own included: a failed audit is worth seeing whoever started it. Partial: the site turned our crawler away.
    all(`SELECT s.hostname, u.email, a.status, a.stage, a.created_at, a.error_detail, COALESCE(a.error, json_extract(a.summary, '$.blocked')) AS reason
         FROM audits a JOIN sites s ON s.id = a.site_id JOIN users u ON u.id = a.user_id
         WHERE a.created_at >= ? AND (a.status = 'failed' OR (a.status = 'complete' AND json_extract(a.summary, '$.blocked') IS NOT NULL)) ORDER BY a.created_at DESC LIMIT 20`, sinceDay),
  ]);

  return json({
    days, currency, include_demo: demo, include_own: own.include,
    costs: { by_provider: costRows, total_usd: costRows.reduce((s, r) => s + r.usd, 0), audits: auditCost.n, avg_per_audit_usd: auditCost.avg_usd, max_per_audit_usd: auditCost.max_usd },
    audits: { by_status: Object.fromEntries(auditStatus.map(r => [r.status, r.n])), stuck: auditStuck?.n ?? 0, problems: auditProblems, continuation: canContinue(env) },
    kpis: {
      users: users.total, users_recent: users.recent ?? 0, paid_active: paid.n,
      scans: scans.n, reports_sent: reports.n, visits: visits.views, visitors: visits.visitors,
    },
    revenue, plan_mix: planMix, pages, series,
    ai_check: await aiHealth(db, env),
  });
}

/** Is the free AI check working? From the last success / failure the check recorded. */
async function aiHealth(db, env) {
  const rows = (await db.prepare("SELECT key, value FROM meta WHERE key LIKE 'ai_%'").all()).results;
  const get = k => { try { return JSON.parse(rows.find(r => r.key === k)?.value || "null"); } catch { return null; } };
  const engine = (id, label, configured) => {
    const ok = get(`ai_${id}_last_ok`), err = get(`ai_${id}_last_error`);
    return { id, label, configured, last_ok_at: ok?.at || null, last_error: err, failing: configured && !!err && (!ok || err.at > ok.at) };
  };
  const lastOk = get("ai_last_ok"), lastError = get("ai_last_error");
  return {
    configured: !!env.ANTHROPIC_API_KEY,
    key: apiKeyHint(env.ANTHROPIC_API_KEY_RAW || env.ANTHROPIC_API_KEY),
    model: env.ANTHROPIC_API_KEY ? (env.FREE_AI_MODEL || claudeModel(env)) : null,
    last_ok_at: lastOk?.at || null,
    last_error: lastError,
    failing: !env.ANTHROPIC_API_KEY || (!!lastError && (!lastOk || lastError.at > lastOk.at)),
    engines: [...freeEngines(env).map(p => engine(p.id, p.label, p.configured(env))),
      engine("web_search", "Claude web search (used when Claude names nobody)", !!env.ANTHROPIC_API_KEY),
      engine("simulator", "Rank Simulator (Claude)", !!env.ANTHROPIC_API_KEY)],
  };
}

async function adminAnalytics({ request, db, env, url }) {
  await requireAdmin(db, request, env);
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30));
  return json(await visitorAnalytics(db, days, ownData(env, url.searchParams.get("own") === "1")));
}

async function adminSessionsExport({ request, db, env, url }) {
  await requireAdmin(db, request, env);
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30));
  return json(await exportSessions(db, days, ownData(env, url.searchParams.get("own") === "1")));
}

async function adminUsers({ request, db, env, url }) {
  await requireAdmin(db, request, env);
  const q = str(url.searchParams.get("q"), 100);
  const like = `%${q}%`;
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const noDemo = url.searchParams.get("demo") === "1" ? "" : "AND u.role != 'demo'";
  const where = `WHERE (? = '' OR u.email LIKE ? OR u.name LIKE ? OR u.company LIKE ?) ${noDemo}`;
  const { results } = await db.prepare(`
    SELECT u.id, u.email, u.name, u.company, u.role, u.status, u.plan, u.plan_expires_at, u.email_verified_at,
      u.created_at, u.last_login_at, u.is_test, u.site_limit, EXISTS (SELECT 1 FROM agency_brands WHERE user_id = u.id) AS agency, u.id IN (${ownData(env).users}) AS is_own,
      (SELECT COUNT(*) FROM sites WHERE user_id = u.id AND status != 'removed') AS sites,
      (SELECT score FROM scans WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) AS last_score,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE user_id = u.id AND status = 'paid') AS paid_total
    FROM users u ${where} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`).bind(q, like, like, like, limit, offset).all();
  const { n } = await db.prepare(`SELECT COUNT(*) AS n FROM users u ${where}`).bind(q, like, like, like).first();
  return json({
    total: n,
    users: results.map(u => ({ ...u, plan_active: effectivePlan(u), email_verified: !!u.email_verified_at })),
  });
}

async function adminUpdateUser({ request, db, env, params }) {
  const admin = await requireAdmin(db, request, env);
  const body = await readJson(request);
  const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(params[0]).first();
  if (!user) throw new HttpError(404, "User not found.");
  if (body.role) throw new HttpError(400, "Admins are added and removed by the CEO, in the Team tab.");
  if (user.id !== admin.id && isAdmin(user, env) && !isCeo(admin)) throw new HttpError(403, "Only the CEO can change another admin's account.");
  const now = nowIso();
  if (body.site_limit !== undefined) {
    const n = body.site_limit;
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new HttpError(400, "The number of websites must be from 1 to 200.");
    const has = (await db.prepare("SELECT COUNT(*) AS n FROM sites WHERE user_id = ? AND status != 'removed'").bind(user.id).first()).n;
    if (n < has) throw new HttpError(400, `This account has ${has} websites. Remove some first, or allow at least ${has}.`);
    await db.prepare("UPDATE users SET site_limit = ?, updated_at = ? WHERE id = ?").bind(n > 1 ? n : null, now, user.id).run();
  }

  if (body.status === "active" || body.status === "disabled") {
    if (user.id === admin.id && body.status === "disabled") throw new HttpError(400, "You can't disable your own account.");
    await db.prepare("UPDATE users SET status = ?, updated_at = ? WHERE id = ?").bind(body.status, now, user.id).run();
    if (body.status === "disabled") await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
  }
  if (typeof body.is_test === "boolean") await db.prepare("UPDATE users SET is_test = ?, updated_at = ? WHERE id = ?").bind(body.is_test ? 1 : 0, now, user.id).run();
  if (body.agency === true) await db.prepare("INSERT OR IGNORE INTO agency_brands (user_id, name, updated_at) VALUES (?, ?, ?)").bind(user.id, str(user.company, 60) || null, now).run();
  if (body.agency === false) await db.prepare("DELETE FROM agency_brands WHERE user_id = ?").bind(user.id).run();
  if (body.plan && PLANS[body.plan]) {
    const amount = Math.round(Number(body.payment?.amount || 0) * 100);
    if (amount > 0) {
      // Manual payment (e.g. a Razorpay link paid outside the webhook) so revenue stats stay complete.
      await db.prepare(`INSERT INTO payments (id, user_id, email, provider, provider_ref, plan, amount, currency, status, applied_at, created_at)
        VALUES (?, ?, ?, 'manual', ?, ?, ?, ?, 'paid', ?, ?)`).bind(crypto.randomUUID(), user.id, user.email,
        str(body.payment.ref, 100) || crypto.randomUUID(), body.plan, amount,
        str(body.payment.currency, 3).toUpperCase() || (env.CURRENCY || CASHFREE_CURRENCY).toUpperCase(), now, now).run();
    }
    await activatePlan(db, user.id, body.plan);
  }
  const changes = [body.plan && PLANS[body.plan] && `plan: ${body.plan}`, ["active", "disabled"].includes(body.status) && `account: ${body.status}`,
    typeof body.is_test === "boolean" && `test account: ${body.is_test ? "yes" : "no"}`,
    typeof body.agency === "boolean" && `agency branding: ${body.agency ? "on" : "off"}`,
    body.site_limit !== undefined && `websites: ${body.site_limit}`].filter(Boolean);
  if (changes.length) await logAdmin(db, admin, "Changed account", user.email, changes.join(", "));
  const fresh = await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
  return json({ user: { ...presentUser(fresh, env), status: fresh.status, role: fresh.role } });
}

// ─── payments webhook ─────────────────────────────────────────────────────────

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Verifies the provider's signature and turns the event into a payment, or null if it isn't one. */
async function parsePaymentEvent(request, env, raw) {
  const h = request.headers;
  if (h.get("stripe-signature")) {
    if (!env.STRIPE_SECRET) throw new HttpError(400, "STRIPE_SECRET not set.");
    const parts = Object.fromEntries(h.get("stripe-signature").split(",").map(p => p.split("=")));
    const v1s = h.get("stripe-signature").split(",").filter(p => p.startsWith("v1=")).map(p => p.slice(3));
    const expected = await hmacHex(env.STRIPE_SECRET, `${parts.t}.${raw}`);
    if (!v1s.some(v => safeEqual(v, expected)) || Math.abs(Date.now() / 1000 - Number(parts.t)) > 300)
      throw new HttpError(400, "Bad signature.");
    const e = JSON.parse(raw);
    if (e.type !== "checkout.session.completed") return null;
    const s = e.data.object;
    return { provider: "stripe", ref: s.id, email: s.customer_details?.email || s.customer_email, plan: s.metadata?.plan,
      amount: s.amount_total ?? 0, currency: s.currency };
  }
  if (h.get("x-razorpay-signature")) {
    if (!env.RAZORPAY_SECRET) throw new HttpError(400, "RAZORPAY_SECRET not set.");
    if (!safeEqual(h.get("x-razorpay-signature"), await hmacHex(env.RAZORPAY_SECRET, raw))) throw new HttpError(400, "Bad signature.");
    const e = JSON.parse(raw);
    if (e.event !== "payment.captured") return null;
    const p = e.payload.payment.entity;
    return { provider: "razorpay", ref: p.id, email: p.email, plan: p.notes?.plan, amount: p.amount, currency: p.currency };
  }
  if (h.get("x-signature")) {
    if (!env.LEMONSQUEEZY_SECRET) throw new HttpError(400, "LEMONSQUEEZY_SECRET not set.");
    if (!safeEqual(h.get("x-signature"), await hmacHex(env.LEMONSQUEEZY_SECRET, raw))) throw new HttpError(400, "Bad signature.");
    const e = JSON.parse(raw);
    if (e.meta?.event_name !== "order_created") return null;
    const a = e.data.attributes;
    return { provider: "lemonsqueezy", ref: String(e.data.id), email: a.user_email, plan: e.meta.custom_data?.plan,
      amount: a.total, currency: a.currency };
  }
  throw new HttpError(400, "Unsigned webhook rejected.");
}

/**
 * Why a signed payment event still can't grant a plan, or null if it can. Fails closed: the plan must
 * be named, and the amount (minor units) must be at least that plan's price in our currency.
 * Paying more is accepted (for example tax added on top); paying less is not.
 */
function paymentProblem(p) {
  if (p.plan !== "180day") return p.plan === "lifetime" ? "the Lifetime plan is no longer sold" : `unknown plan "${p.plan ?? ""}"`;
  if (!p.ref) return "missing payment reference";
  const currency = String(p.currency || "").toUpperCase();
  const plan = PLANS[p.plan];
  // Accept USD (Stripe) or INR (Cashfree/Razorpay); validate amount against the matching minor-unit price.
  const minAmount = currency === CASHFREE_CURRENCY ? plan.cashfree_price : (currency === PRICE_CURRENCY ? plan.price : null);
  if (minAmount === null) return `currency ${currency || "missing"}, expected ${PRICE_CURRENCY} or ${CASHFREE_CURRENCY}`;
  const amount = Number(p.amount);
  if (!Number.isInteger(amount) || amount < minAmount) return `amount ${p.amount} is below the ${minAmount} ${currency} price`;
  return null;
}

async function webhook({ request, db, env }) {
  const raw = await request.text();
  if (raw.length > 256 * 1024) throw new HttpError(413, "Request too large.");
  const p = await parsePaymentEvent(request, env, raw);
  if (!p || !p.email) return json({ received: true });
  const email = String(p.email).trim().toLowerCase();
  const problem = paymentProblem(p);
  // A rejected event is kept for the record (status 'rejected' never counts as revenue or grants a plan),
  // and answered 200 so the provider stops retrying something that will never be accepted.
  const res = await db.prepare(`INSERT OR IGNORE INTO payments (id, email, provider, provider_ref, plan, amount, currency, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), email, p.provider, String(p.ref || crypto.randomUUID()),
    problem ? String(p.plan || "unknown").slice(0, 20) : p.plan, Number.isFinite(Number(p.amount)) ? Math.round(Number(p.amount)) : 0,
    String(p.currency || "").toUpperCase().slice(0, 3) || "?", problem ? "rejected" : "paid", nowIso()).run();
  if (problem) {
    console.error(`[webhook] ${p.provider} payment ${p.ref} rejected: ${problem}`);
    return json({ received: true, rejected: problem });
  }
  if (!res.meta?.changes) return json({ received: true, duplicate: true }); // provider retried

  // Verified accounts get the plan now; otherwise it's applied when the owner confirms the email.
  const user = await db.prepare("SELECT id, email_verified_at FROM users WHERE email = ?").bind(email).first();
  if (user?.email_verified_at) await claimPayments(db, user.id, email);
  return json({ received: true });
}

// ─── checkout (Cashfree, or Dodo Payments for dollars) ────────────────────────────────────────────────────────
// Flow: POST /checkout creates a 'pending' payments row and a Cashfree order -> the browser opens
// Cashfree's checkout with the payment_session_id -> Cashfree returns to /payment?order_id=... and
// calls /api/webhook/cashfree. Both of those only *prompt* settleCashfreeOrder(), which asks
// Cashfree's API for the order and grants the plan once, when the order is PAID. The order belongs
// to the logged-in user, so no email matching is needed. Dodo works the same way, except that the browser goes to its
// checkout_url and its webhook is /api/webhook/dodo (see lib/dodo.js).

async function startCheckout({ request, db, env }) {
  const user = await requireUser(db, request);
  const body = await readJson(request);
  const plan = body.plan;
  const dfy = plan === DFY_PLAN;
  if (plan !== "180day" && !dfy) throw new HttpError(400, "Only the 180-Day Pass is currently available.");
  // Our terms: the list of work is agreed in writing before the client pays.
  if (dfy && body.agreed !== true) throw new HttpError(400, "Please confirm that we've agreed the list of work with you first.");
  // Rupees, or US dollars for a visitor outside India once dollar payments are on (see chargeCurrency).
  // "We do it for you" is always in rupees: Dodo only sells the pass.
  // An admin can send test_country to open the dollar checkout from India, without paying.
  const country = (isAdmin(user, env) && str(body.test_country, 2)) || visitorCountry(request, env);
  const currency = dfy ? CASHFREE_CURRENCY : chargeCurrency(env, country);
  const provider = payProvider(env, currency);
  if (!provider) throw new HttpError(503, "Online payment isn't switched on yet. Email info@heyranks.com to upgrade.");
  if (!dfy && effectivePlan(user) === "lifetime") throw new HttpError(400, "You already have the Lifetime plan.");
  // One pass would otherwise renew every website an agency has.
  if (user.site_limit > 1) throw new HttpError(400, `Your plan covers ${user.site_limit} websites. Email info@heyranks.com and we'll send you the price to renew.`);
  await rateLimit(db, `checkout:${user.id}`, 10, 600, "Too many payment attempts. Please wait a few minutes.");
  const mode = cashfreeMode(env);

  // The public launch offer applies to every order, whichever button it came from: nobody pays more than the site advertises.
  const live = publicOffer(), offer = live?.plan === plan ? live : null;
  // Validate coupon (if provided). Config coupons are always valid; DB coupons are atomically reserved.
  let couponCode = null;
  let discountPct = 0;
  const rawCode = str(body.coupon_code, 50).toUpperCase();
  if (rawCode) {
    const coupon = await resolveCoupon(db, rawCode, plan);
    if (!coupon) throw new HttpError(400, "Coupon code not found or expired.");
    if (coupon.source === "db" && !(offer?.discount_pct >= coupon.discount_pct)) {
      const { meta } = await db.prepare(
        "UPDATE coupons SET uses = uses + 1, updated_at = ? WHERE code = ? AND uses < max_uses"
      ).bind(nowIso(), rawCode).run();
      if (!meta.changes) throw new HttpError(400, "This coupon has already been fully used.");
    }
    couponCode = rawCode;
    discountPct = coupon.discount_pct;
  }
  if (offer && offer.discount_pct >= discountPct) { couponCode = offer.code; discountPct = offer.discount_pct; }

  const baseAmount = dfy ? dfyPrice(currency) : planPrice(plan, currency);
  const amount = discountPct > 0 ? Math.round(baseAmount * (1 - discountPct / 100)) : baseAmount;
  // Whose referral link brought this buyer, if anyone's (the pass only).
  const ref = dfy ? null : await referralFor(db, body.ref, user.email);
  // A double-click or quick retry reuses the order that's already open (same price, and no personal coupon).
  if (provider === "cashfree" && (!couponCode || couponCode === offer?.code)) {
    const open = await db.prepare(`SELECT provider_ref, session_id FROM payments
      WHERE user_id = ? AND provider = 'cashfree' AND plan = ? AND status = 'pending' AND coupon_code IS ? AND session_id IS NOT NULL AND created_at > ?
        AND currency = ? AND amount = ? AND ref_code IS ?
      ORDER BY created_at DESC LIMIT 1`).bind(user.id, plan, couponCode, new Date(Date.now() - 30 * 60_000).toISOString(), currency, amount, ref).first();
    if (open) return json({ order_id: open.provider_ref, payment_session_id: open.session_id, mode });
  }

  const orderId = `hr_${crypto.randomUUID().replace(/-/g, "")}`;
  // Our record exists before the provider knows about the order, so a webhook can always find it.
  await db.prepare(`INSERT INTO payments (id, user_id, email, provider, provider_ref, plan, amount, currency, status, coupon_code, ref_code, ref_pct, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, (SELECT pct FROM referral_partners WHERE code = ?), ?)`)
    .bind(crypto.randomUUID(), user.id, user.email, provider, orderId, plan, amount, currency, couponCode, ref, ref, nowIso()).run();

  const origin = siteOrigin(request, env);
  let order;
  try {
    order = provider === "dodo" ? await createCheckout(env, {
      orderId, amount, email: user.email, name: user.name || user.email.split("@")[0],
      returnUrl: `${origin}/payment?order_id=${orderId}`, cancelUrl: `${origin}/checkout?plan=${plan}`,
    }) : await createOrder(env, {
      order_id: orderId,
      order_amount: amount / 100,
      order_currency: currency,
      customer_details: {
        customer_id: user.id, customer_email: user.email,
        customer_name: user.name || user.email.split("@")[0], customer_phone: cashfreePhone(user.whatsapp),
      },
      order_note: `HeyRanks ${dfy ? DFY_LABEL : PLANS[plan].label}${discountPct ? ` (${discountPct}% off — coupon ${couponCode})` : ""}`,
      order_meta: {
        return_url: `${origin}/payment?order_id={order_id}`,
        // Cashfree only calls https URLs. Locally, the return page settles the order instead.
        ...(origin.startsWith("https://") ? { notify_url: `${origin}/api/webhook/cashfree` } : {}),
      },
      order_tags: { user_id: user.id, plan, ...(couponCode ? { coupon: couponCode } : {}) },
    });
  } catch {
    // If a coupon was reserved but the order creation failed, release the use.
    if (couponCode) {
      await db.prepare("UPDATE coupons SET uses = uses - 1, updated_at = ? WHERE code = ?").bind(nowIso(), couponCode).run();
    }
    await db.prepare("UPDATE payments SET status = 'failed' WHERE provider = ? AND provider_ref = ?").bind(provider, orderId).run();
    throw new HttpError(502, "We couldn't start the payment. Please try again in a minute.");
  }
  await db.prepare("UPDATE payments SET session_id = ? WHERE provider = ? AND provider_ref = ?")
    .bind(provider === "dodo" ? order.session_id : order.payment_session_id, provider, orderId).run();
  if (provider === "dodo") return json({ order_id: orderId, checkout_url: order.checkout_url, mode: dodoMode(env), discount_pct: discountPct, amount_paise: amount, currency });
  return json({ order_id: orderId, payment_session_id: order.payment_session_id, mode, discount_pct: discountPct, amount_paise: amount, currency });
}

/** Looks up a coupon from config (always) then DB (fallback). Returns null if not found/valid. */
async function resolveCoupon(db, code, plan) {
  const now = nowIso();
  // Config coupons first (like growth-offers in market_forecast_web)
  const cfg = COUPON_CONFIG.find(c => c.code === code && c.plan === plan && c.active);
  if (cfg) {
    if (cfg.expires_at && cfg.expires_at < now) return null;
    return { discount_pct: cfg.discount_pct, max_uses: cfg.max_uses, source: "config" };
  }
  // DB coupons (admin-created)
  const row = await db.prepare(
    "SELECT discount_pct, max_uses, uses, expires_at FROM coupons WHERE code = ? AND plan = ?"
  ).bind(code, plan).first();
  if (!row) return null;
  if (row.expires_at && row.expires_at < now) return null;
  if (row.uses >= row.max_uses) return null;
  return { discount_pct: row.discount_pct, max_uses: row.max_uses, source: "db" };
}

/** Public: check whether a coupon code is valid and what discount it gives. */
async function validateCoupon({ request, url, db, env }) {
  const code = str(url.searchParams.get("code"), 50).toUpperCase();
  const plan = str(url.searchParams.get("plan"), 20) || "180day";
  if (!code) throw new HttpError(400, "Missing code.");
  const coupon = await resolveCoupon(db, code, plan);
  if (!coupon) throw new HttpError(404, "Coupon not found or expired.");
  const currency = chargeCurrency(env, visitorCountry(request, env));
  const baseAmount = PLANS[plan] ? planPrice(plan, currency) : 0;
  const finalAmount = Math.round(baseAmount * (1 - coupon.discount_pct / 100));
  // final_amount_paise is in minor units of `currency` (cents for USD); the name predates USD.
  return json({ valid: true, discount_pct: coupon.discount_pct, final_amount_paise: finalAmount, final_amount_inr: currency === "INR" ? finalAmount / 100 : null,
    base_amount: baseAmount, currency });
}

async function adminListCoupons({ request, db, env, params }) {
  await requireAdmin(db, request, env);
  const { results } = await db.prepare("SELECT * FROM coupons ORDER BY created_at DESC").all();
  return json({ coupons: results });
}

async function adminCreateCoupon({ request, db, env, params }) {
  await requireAdmin(db, request, env);
  const body = await readJson(request);
  const code = str(body.code, 50).toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!code) throw new HttpError(400, "code is required (letters, digits, _ and - only).");
  const discountPct = Number(body.discount_pct);
  if (!Number.isInteger(discountPct) || discountPct < 1 || discountPct > 99) throw new HttpError(400, "discount_pct must be 1–99.");
  const maxUses = Number(body.max_uses ?? 1);
  if (!Number.isInteger(maxUses) || maxUses < 1) throw new HttpError(400, "max_uses must be ≥ 1.");
  const plan = str(body.plan, 20) || "180day";
  if (!PLANS[plan]) throw new HttpError(400, `Unknown plan "${plan}".`);
  const expiresAt = body.expires_at ? str(body.expires_at, 30) : null;
  const now = nowIso();
  const existing = await db.prepare("SELECT code FROM coupons WHERE code = ?").bind(code).first();
  if (existing) throw new HttpError(409, `Coupon "${code}" already exists.`);
  await db.prepare(`INSERT INTO coupons (code, discount_pct, max_uses, uses, expires_at, plan, created_at, updated_at)
    VALUES (?, ?, ?, 0, ?, ?, ?, ?)`).bind(code, discountPct, maxUses, expiresAt, plan, now, now).run();
  return json({ created: true, code, discount_pct: discountPct, max_uses: maxUses, plan, expires_at: expiresAt }, 201);
}

async function adminDeleteCoupon({ request, db, env, params }) {
  await requireAdmin(db, request, env);
  const code = decodeURIComponent(params[0]).toUpperCase();
  const { meta } = await db.prepare("DELETE FROM coupons WHERE code = ?").bind(code).run();
  if (!meta.changes) throw new HttpError(404, "Coupon not found.");
  return json({ deleted: true, code });
}

/** Sends the receipt email if this settlement is the one that switched the plan on. */
async function receiptIfGranted(env, ctx, s) {
  if (!s.granted) return;
  const mail = notifyPlanActivated(env, s).catch(err => console.error("[payments] receipt email failed", err));
  ctx?.waitUntil ? ctx.waitUntil(mail) : await mail;
}

async function checkoutStatus({ request, db, env, ctx, params }) {
  const user = await requireUser(db, request);
  const pay = await db.prepare("SELECT user_id, provider, amount, currency FROM payments WHERE provider IN ('cashfree', 'dodo') AND provider_ref = ?").bind(params[0]).first();
  if (!pay || pay.user_id !== user.id) throw new HttpError(404, "Order not found.");
  await rateLimit(db, `cfstatus:${user.id}`, 60, 600);
  const result = await (pay.provider === "dodo" ? settleDodoOrder : settleCashfreeOrder)(db, env, params[0]);
  await receiptIfGranted(env, ctx, result);
  const fresh = await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
  return json({ status: result.status, plan: result.plan, amount: pay.amount, currency: pay.currency, user: presentUser(fresh, env) });
}

async function dodoWebhook({ request, db, env, ctx }) {
  const raw = await request.text();
  if (raw.length > 256 * 1024) throw new HttpError(413, "Request too large.");
  if (!dodoConfigured(env) || !(await verifyDodoWebhook(env, raw, request.headers))) throw new HttpError(401, "Invalid signature.");
  // A failure here returns 500, so Dodo retries the webhook later.
  const result = await handleDodoEvent(db, env, JSON.parse(raw));
  await receiptIfGranted(env, ctx, result);
  return json({ received: true, status: result.status });
}

async function cashfreeWebhook({ request, db, env, ctx }) {
  const raw = await request.text();
  const ok = await verifyWebhook(env, raw, request.headers.get("x-webhook-signature"), request.headers.get("x-webhook-timestamp"));
  if (!ok) throw new HttpError(401, "Invalid signature.");
  const event = JSON.parse(raw);
  const type = String(event.type || "").toUpperCase();
  const data = event.data || {};

  if (type.startsWith("REFUND")) {
    const r = data.refund || {};
    if (r.order_id && String(r.refund_status || "").toUpperCase() === "SUCCESS") {
      const pay = await db.prepare("SELECT * FROM payments WHERE provider = 'cashfree' AND provider_ref = ?").bind(r.order_id).first();
      // A full refund takes the access away; a partial refund leaves it.
      if (pay && Math.round(Number(r.refund_amount) * 100) >= pay.amount) {
        const flipped = await db.prepare("UPDATE payments SET status = 'refunded' WHERE id = ? AND status = 'paid' RETURNING id").bind(pay.id).first();
        if (flipped && pay.user_id) await revokePlan(db, pay.user_id, pay.plan);
      }
    }
    return json({ received: true });
  }

  const orderId = data.order?.order_id;
  if (!orderId) return json({ received: true });
  // A failure here returns 500, so Cashfree retries the webhook later.
  const result = await settleCashfreeOrder(db, env, String(orderId));
  await receiptIfGranted(env, ctx, result);
  return json({ received: true, status: result.status });
}

// ─── jobs ─────────────────────────────────────────────────────────────────────

async function manualDaily({ request, env, opts }) {
  if (!env.ADMIN_SECRET || request.headers.get("x-admin-secret") !== env.ADMIN_SECRET) throw new HttpError(401, "Unauthorized");
  return json(await runDaily(env, opts.jobOpts));
}

async function cron({ request, env, opts }) {
  if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) throw new HttpError(401, "Unauthorized");
  console.log("[cron] daily job started", nowIso());
  const result = await runDaily(env, opts.jobOpts);
  console.log("[cron] daily job done", JSON.stringify(result));
  return json(result);
}
