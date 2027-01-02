/**
 * The customer dashboard's main view (GET /api/sites/:id/journey):
 *   journey      where the customer is in their plan ("Day 28 of 180")
 *   rings        website health, AI knows you, AI recommends you, fixes done
 *   since        the plan's first full audit next to the latest one: score, AI answers, fixes confirmed live
 *   checkpoints  one per 30 days of the plan, each with the last full audit inside it
 *   tasks        the next fixes, most useful first (the next 3 are shown; finishing one moves the next up)
 *   feed         the work HeyRanks did for this site: scans, full audits, AI checks, fix re-checks, daily up-checks
 *
 * Everything comes from stored results. Nothing is estimated or invented: a ring with no data says so.
 */
import { effectivePlan, PLANS } from "./plans.js";
import { presentFinding, CHECKS, SEVERITY_RANK } from "./catalog.js";
import { organizationalDomain } from "./domain.js";
import { codeSnippet } from "./scan.js";
import { priorityRank, monthTasks, mergeSpeed, adviceDone, ADVICE_CHECKS } from "./analysis.js";
import { downReason } from "./uptime.js";
import { periodRange } from "./reports.js";
import { AI_PROVIDERS } from "./providers.js";
import { publicLabel, publicAnswer } from "./ai-names.js";

const DAY = 864e5;
const CHECKPOINT_DAYS = 30;
const NEXT_TASKS = 3;
const iso = t => new Date(t).toISOString();
const parse = (s, fallback) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// ─── plan window & checkpoints ────────────────────────────────────────────────

/**
 * Where the customer is in their plan. A 180-day pass bought on top of an unexpired one extends it,
 * so the window is the whole run of back-to-back passes ("Day 200 of 360"). Free and Lifetime count
 * from when the site was added and have no end.
 */
export function journeyWindow(user, site, now = Date.now()) {
  const plan = effectivePlan(user, iso(now));
  if (plan === "180day") {
    const days = PLANS["180day"].days;
    const end = Date.parse(user.plan_expires_at);
    const passes = Math.max(1, Math.ceil((end - now) / (days * DAY)));
    const start = end - passes * days * DAY;
    const total = passes * days;
    return { plan, start: iso(start), end: iso(end), total, day: Math.min(total, Math.max(1, Math.floor((now - start) / DAY) + 1)) };
  }
  const start = Date.parse(site.created_at);
  return { plan, start: iso(start), end: null, total: null, day: Math.max(1, Math.floor((now - start) / DAY) + 1) };
}

/**
 * One checkpoint per 30 days of a paid plan, with the last full audit that finished inside it.
 * `audits` are complete audits, oldest first: { id, score, finished_at, score_version }.
 * Lifetime plans show the last 5 months and the next one.
 */
export function checkpoints(win, audits, now = Date.now()) {
  if (win.plan === "free") return [];
  const start = Date.parse(win.start), span = CHECKPOINT_DAYS * DAY;
  const count = win.total ? Math.ceil(win.total / CHECKPOINT_DAYS) : Math.floor((now - start) / span) + 2;
  const out = [];
  let prev = null;
  for (let i = 0; i < count; i++) {
    const from = start + i * span;
    const to = win.end ? Math.min(from + span, Date.parse(win.end)) : from + span;
    const inside = audits.filter(a => { const t = Date.parse(a.finished_at); return t >= from && t < to; });
    const last = inside.at(-1) || null;
    out.push({
      n: i + 1, day: i * CHECKPOINT_DAYS + 1, from: iso(from), to: iso(to),
      status: to <= now ? "done" : from <= now ? "current" : "upcoming",
      audits: inside.length, audit_id: last?.id || null, score: last?.score ?? null,
      // Scores from different scoring methods aren't comparable, so no change is shown across one.
      change: last && prev && (prev.score_version ?? 1) === (last.score_version ?? 1) ? last.score - prev.score : null,
    });
    if (last) prev = last;
  }
  return win.total ? out : out.slice(-6);
}

/** The first daily cron run (06:00 UTC) after `t`. */
export function nextCronRun(t) {
  const d = new Date(t);
  let run = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 6);
  if (run <= t) run += DAY;
  return iso(run);
}

/** When this site's next automatic weekly report is due, by the same rules as the daily job (runWeekly in core.js). */
export function weeklyStatus(user, site, now = Date.now()) {
  if (effectivePlan(user, iso(now)) === "free") return { state: "free", next: null };
  if (site.status !== "active") return { state: "paused", next: null };
  const week = periodRange("weekly", iso(now));
  const due = !site.last_weekly_at || site.last_weekly_at < week.start;
  const next = nextCronRun(due ? now : Date.parse(week.end) - 1);
  return user.plan !== "lifetime" && user.plan_expires_at <= next ? { state: "ending", next: null } : { state: "on", next };
}

// ─── tasks ────────────────────────────────────────────────────────────────────

const OFF_SITE = new Set(["keywords", "competitors", "backlinks", "ai_visibility"]);

/** Where the owner (or their developer) does the work. */
export function whereLabel(category, expertise = "") {
  if (OFF_SITE.has(category)) return "Outside your website";
  if (category === "email" || category === "domain" || /DNS|registrar/i.test(expertise)) return "Domain settings";
  if (/hosting/i.test(expertise)) return "Hosting settings";
  return "On your website";
}

/** "15–30 minutes" → "~15–30 min". */
export function shortTime(time) {
  if (!time) return null;
  return `~${String(time).replace(/\s*minutes?\b/i, " min").replace(/\s*hours?\b/i, " h")}`;
}

const SCAN_WHERE = id => /^(spf|dmarc|dkim|mx|domain|dnssec)/.test(id) ? "Domain settings" : /^(https|hsts|x_frame|x_cto|csp|tls)/.test(id) ? "Hosting settings" : "On your website";
const scanSeverity = i => i.severity || (i.w >= 15 ? "high" : i.w >= 10 ? "medium" : "low");

/**
 * Tasks from the latest full audit. Order: the analyst's top priorities, then the plan, then
 * everything else by severity. Ignored findings are left out; informational ones too, unless they're an
 * opportunity (keyword ideas and the like).
 */
export function auditTasks({ summary, findings, statuses, ctx, askedAt = null }) {
  const statusBy = new Map(statuses.map(s => [s.fingerprint, s]));
  const why = new Map((summary.top_priorities || []).map(p => [p.fingerprint, p.why_first]));
  const rank = priorityRank(summary);
  const outcome = new Map((summary.roadmap || []).flatMap(w => w.tasks.filter(t => t.fingerprint).map(t => [t.fingerprint, t.outcome])));

  const tasks = [];
  for (const r of findings) {
    if (r.severity === "info" && !CHECKS[r.check_id]?.opportunity) continue;
    const s = statusBy.get(r.fingerprint);
    if (s?.status === "ignored") continue;
    const d = parse(r.data, {});
    const p = presentFinding({ id: r.id, fingerprint: r.fingerprint, check_id: r.check_id, category: r.category, severity: r.severity, title: r.title, subject: r.subject, ...d }, ctx);
    const verified = parse(s?.verified_result, null);
    tasks.push({
      fingerprint: r.fingerprint, check_id: r.check_id, source: "audit", title: r.title, severity: r.severity, category: r.category, category_label: p.category_label,
      time: shortTime(p.time), where: whereLabel(r.category, p.expertise || ""), expertise: p.expertise,
      why: why.get(r.fingerprint) || p.impact || outcome.get(r.fingerprint) || p.why || null,
      steps: p.steps, code: p.code || null, code_label: p.code_label, verify: p.verify || null, refs: p.refs,
      affected: (d.items || []).map(i => i.url).filter(Boolean).slice(0, 5),
      can_recheck: !p.opportunity, opportunity: p.opportunity,
      progress: s?.status === "done" && (!askedAt || !ADVICE_CHECKS.includes(r.check_id) || adviceDone(r.fingerprint, s.updated_at, askedAt)) ? "done" : "open",
      verified: s?.verified_at ? { at: s.verified_at, passing: verified?.passing ?? null } : null,
    });
  }
  const order = t => rank.has(t.fingerprint) ? rank.get(t.fingerprint) : 1e6 + SEVERITY_RANK[t.severity] * 1e3;
  return tasks.sort((a, b) => order(a) - order(b));
}

const byImportance = (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.w - a.w;
/** The checks whose fix code a free account gets: the 3 most important problems of its scan. */
export const freeFixes = issues => new Set(issues.map(i => ({ id: i.id, severity: scanSeverity(i), w: i.w || 0 })).sort(byImportance).slice(0, 3).map(i => i.id));

/** Tasks from the latest homepage scan: Free plans, or a paid plan before its first full audit finishes. */
export function scanTasks(scan, hostname, full = true) {
  if (!scan) return [];
  const details = parse(scan.details, null);
  const byId = new Map((details?.findings || []).map(f => [f.check_id, f]));
  const issues = parse(scan.issues, []), open = full ? null : freeFixes(issues);
  return issues
    .map(i => ({
      fingerprint: `scan:${i.id}`, source: "scan", title: i.label, severity: scanSeverity(i), category: null,
      time: null, where: SCAN_WHERE(i.id), why: i.fix, steps: [], code: (!open || open.has(i.id)) && codeSnippet(i, hostname, byId.get(i.id)) || null, locked: !!open && !open.has(i.id),
      verify: null, refs: [], affected: [], can_recheck: false, progress: "open", verified: null, w: i.w || 0,
    }))
    .sort(byImportance);
}

// ─── AI rings ─────────────────────────────────────────────────────────────────

const shortProvider = publicLabel; // customers never see which AI we ask

// The brand question is "What do you know about <brand> (<domain>)?". An answer that says it doesn't know
// (or can't find anything) doesn't count as knowing you. Conservative on purpose: hedged answers don't count.
const DONT_KNOW = new RegExp([
  String.raw`\bi (?:do not|don't|didn't|cannot|can't|could not|couldn't) (?:have|find|locate|provide|verify|confirm)\b[^.]{0,60}?\b(?:information|details|data|knowledge|records?)\b`,
  String.raw`\b(?:i'm|i am) not (?:familiar|aware)\b`, String.raw`\bnot familiar with\b`,
  String.raw`\bno (?:specific |reliable |detailed |verified |widely available |public(?:ly available)? )?information (?:about|on|regarding)\b`,
  String.raw`\bunable to (?:find|locate|verify)\b`, String.raw`\bnot in my (?:training|knowledge)\b`,
  String.raw`\bdoesn't appear in my\b`, String.raw`\bno (?:knowledge|record) of\b`,
].join("|"), "i");

export function knowsBrand(answer) {
  const text = String(answer || "").trim();
  return text.length > 40 && !DONT_KNOW.test(text.slice(0, 600));
}

const clip = s => publicAnswer(s || "").slice(0, 1500);
const ASSISTANTS = AI_PROVIDERS.map(p => ({ id: p.id, label: shortProvider(p.label) }));

/**
 * One row per assistant HeyRanks can ask: what it said without your name (a customer question) and with it
 * ("What do you know about …?"). Every verdict carries the question, the answer and the time, so
 * the owner can read exactly what we counted. Assistants that weren't asked say why.
 */
export function aiMatrix(mod) {
  const results = mod?.data?.results || [], providers = mod?.data?.providers || [];
  return ASSISTANTS.map(a => {
    const inRun = providers.find(p => p.provider === a.id);
    const rs = results.filter(r => r.provider === a.id), ok = rs.filter(r => !r.error);
    const brand = ok.find(r => r.brand_question), recs = ok.filter(r => !r.brand_question), named = recs.filter(r => r.brand_mentioned);
    const why = !inRun ? "Not switched on in HeyRanks yet." : rs.length && !ok.length ? "Didn't answer this time." : null;
    const sample = named[0] || recs[0];
    return {
      label: a.label,
      without: recs.length
        ? { state: named.length ? "recommended" : "not_recommended", named_in: named.length, answers: recs.length, question: sample.question, answer: clip(sample.answer), asked_at: sample.asked_at || null }
        : { state: "not_checked", why: why || "No customer questions were asked this time." },
      with: brand
        ? { state: knowsBrand(brand.answer) ? "knows" : "unknown", question: brand.question, answer: clip(brand.answer), asked_at: brand.asked_at || null }
        : { state: "not_checked", why: why || "Not asked this time." },
    };
  });
}

/** "AI knows you" and "AI recommends you" from an audit's ai_visibility module. */
export function aiFromAudit(mod) {
  if (!mod?.data?.providers) return { status: mod?.status || "none", message: mod?.message || null, knows: null, recommends: null, questions: [], matrix: aiMatrix(null), alternatives: null };
  const results = mod.data.results || [];
  const knows = mod.data.providers.map(p => {
    const r = results.find(x => x.provider === p.provider && x.brand_question && !x.error);
    return { label: shortProvider(p.label), knows: r ? knowsBrand(r.answer) : null };
  }).filter(k => k.knows !== null);
  const rec = mod.data.providers.filter(p => p.answered > 0).map(p => ({ label: shortProvider(p.label), named: p.mentioned > 0, named_in: p.mentioned, answers: p.answered }));
  return {
    status: mod.status, source: "audit", checked_at: mod.fetched_at || null, message: mod.message || null,
    knows: knows.length ? { yes: knows.filter(k => k.knows).length, of: knows.length, providers: knows } : null,
    recommends: rec.length ? { yes: rec.filter(r => r.named).length, of: rec.length, named_in: rec.reduce((n, r) => n + r.named_in, 0), answers: rec.reduce((n, r) => n + r.answers, 0), providers: rec } : null,
    questions: (mod.data.questions || []).filter(q => !q.brand_question && q.answered)
      .map(q => ({ question: q.question, answered: q.answered, mentions: q.mentions, competitors: q.competitors_mentioned || [] })),
    sample_size: mod.data.sample_size ?? null, reused: !!mod.reused,
    matrix: aiMatrix(mod),
    // null: this AI check ran before HeyRanks listed alternatives; they appear after the next one.
    alternatives: Array.isArray(mod.data.alternatives) ? mod.data.alternatives.map(a => ({ ...a, named_by: (a.named_by || []).map(shortProvider) })) : null,
  };
}

/** The free homepage AI check (Claude, a few answers), for accounts without a full audit's AI data. */
export function aiFromFreeCheck(row) {
  const ai = parse(row?.ai, null);
  if (!ai || ai.status !== "ok" || !ai.samples) return null;
  const others = (ai.recommendations || []).filter(r => !r.is_you);
  const listed = (ai.answers?.[0] || []).map(r => r.name).filter(Boolean);
  return {
    status: "ok", source: "free_check", checked_at: row.created_at, message: null, knows: null,
    recommends: { yes: ai.mentioned_in > 0 ? 1 : 0, of: 1, named_in: ai.mentioned_in, answers: ai.samples, providers: [{ label: shortProvider("Claude"), named: ai.mentioned_in > 0, named_in: ai.mentioned_in, answers: ai.samples }] },
    questions: ai.question ? [{ question: ai.question, answered: ai.samples, mentions: ai.mentioned_in, competitors: others.slice(0, 5).map(r => r.name) }] : [],
    sample_size: ai.samples, reused: false,
    matrix: ASSISTANTS.map(a => a.id === "anthropic"
      ? { label: a.label,
          without: { state: ai.mentioned_in ? "recommended" : "not_recommended", named_in: ai.mentioned_in, answers: ai.samples, question: ai.question || null,
            answer: listed.length ? `First answer, in order: ${listed.join(", ")}.` : "", asked_at: row.created_at },
          with: { state: "not_checked", why: "The free check doesn't ask about you by name." } }
      : { label: a.label, without: { state: "not_checked", why: "Not part of the free check." }, with: { state: "not_checked", why: "Not part of the free check." } }),
    // Businesses found by the same question with web search on count too; without them the list could look empty.
    alternatives: [...others, ...(ai.web_names || []).filter(w => !w.is_you && !others.some(o => o.name.toLowerCase() === w.name.toLowerCase())).map(w => ({ ...w, web: true }))].map(r => ({ name: r.name, website: String(r.website || "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").split(/[/?#]/)[0], reason: "", answers: r.count || 1, named_by: [shortProvider(r.web ? "claude_web" : "anthropic")] })),
  };
}

// ─── since you started ────────────────────────────────────────────────────────

/** In how many answers the business was named, counting only the same question put to the same assistant both times. */
function sameAnswers(first, last) {
  const key = r => `${r.provider}|${r.question}`;
  const usable = mod => new Map((mod?.data?.results || []).filter(r => !r.brand_question && !r.error).map(r => [key(r), r]));
  const a = usable(first), b = usable(last), both = [...a.keys()].filter(k => b.has(k));
  const named = m => both.filter(k => m.get(k).brand_mentioned).length;
  return both.length ? { answers: both.length, before: named(a), after: named(b),
    questions: [...new Set(both.map(k => a.get(k).question))], assistants: [...new Set(both.map(k => shortProvider(a.get(k).provider_label || a.get(k).provider)))] } : null;
}

/**
 * The first full audit of the plan next to the latest one, so customers can see what changed, better or worse.
 * Only like with like: scores from the same scoring method, the same questions to the same assistants, and fixes
 * we saw working on the live site (not the ones only marked as done). Null without a full audit.
 */
export function sinceStart({ audits, firstAi = null, lastAi = null, done = [] }) {
  const first = audits[0], last = audits.at(-1);
  if (!first) return null;
  const waiting = first.id === last.id;
  const again = !waiting && firstAi?.fetched_at && lastAi?.fetched_at && firstAi.fetched_at !== lastAi.fetched_at; // a weekly audit reuses the month's answers
  const same = again ? sameAnswers(firstAi, lastAi) : null;
  return {
    waiting, from: first.finished_at, to: last.finished_at, first_audit_id: first.id, last_audit_id: last.id,
    score: waiting ? { before: first.score, after: null }
      : (first.score_version ?? 1) === (last.score_version ?? 1) ? { before: first.score, after: last.score } : null,
    ai: same && { ...same, from: firstAi.fetched_at, to: lastAi.fetched_at },
    ai_waiting: !again && !!firstAi?.fetched_at,
    confirmed: done.filter(d => d.how !== "marked").length,
  };
}

// ─── work log ─────────────────────────────────────────────────────────────────

const SCAN_TITLES = { weekly: "Weekly homepage scan", first: "First homepage scan", manual: "Homepage rescan", legacy: "Homepage scan", demo: "Homepage scan" };
const STAGES = { collect: "checking site-wide settings", crawl: "crawling your pages", links: "checking links", modules: "asking AI assistants and gathering market data", analyze: "writing your plan" };

/** Why each kind of work matters, in one line (shown under each work-log item). */
export const HELPS = {
  audit: "Finds what to fix next, most useful first, and shows what your fixes changed.",
  ai: "Shows whether AI assistants mention you when customers ask, and who they name instead.",
  daily: "If your site goes down or a fix disappears, you hear about it the same day.",
  scan: "Your homepage score, week by week.",
  fix: "A fix only counts once it's live on your site.",
  marked: "The next full audit checks it on your site.",
  start: "Your plan is on the clock: every day below is real work on your site.",
  month: "Each month's score is compared with the month before.",
};

/**
 * Newest first: what's coming next, then what was done. Every item says what happened (text) and why it
 * matters (helps); for plans with a start date, `day` is the plan day it happened on.
 */
export function buildFeed({ win, scans = [], audits = [], current = null, statuses = [], uptime = null, cps = [], now = Date.now() }) {
  const next = [], done = [];
  const paid = win.plan !== "free";
  const start = win.start ? Date.parse(win.start) : null;
  const dayOf = at => { if (!start || win.plan === "free") return null; const d = Math.floor((Date.parse(at) - start) / DAY) + 1; return d >= 1 ? d : null; };

  if (current && ["queued", "running"].includes(current.status)) {
    next.push({ at: current.created_at, state: "running", kind: "audit", title: "Full audit running now", helps: HELPS.audit,
      text: `${STAGES[current.stage] ? `${STAGES[current.stage][0].toUpperCase()}${STAGES[current.stage].slice(1)}` : "Starting"}${current.stage === "crawl" ? ` (${current.pages_crawled} of up to ${current.page_limit} pages)` : ""}. Usually 2–5 minutes.` });
  } else if (paid && audits.length) {
    next.push({ at: nextCronRun(Date.parse(audits.at(-1).created_at) + 6 * DAY), state: "next", kind: "audit", title: "Next weekly full audit", helps: HELPS.audit,
      text: "Re-checks your pages, the fixes you've made and what AI assistants say about you." });
  }
  if (paid) next.push({ at: nextCronRun(now), state: "next", kind: "daily", title: "Next daily site check", helps: HELPS.daily,
    text: "Checks that your site opens, that AI crawlers may read it, and that llms.txt and your business details are still there." });
  const cur = cps.find(c => c.status === "current");
  if (cur) next.push({ at: cur.to, state: "next", kind: "month", title: `Month ${cur.n} wraps up`, helps: HELPS.month,
    text: cur.n === 1 ? "Your score at the end of month 1 becomes the baseline for month 2." : `Your month-${cur.n} score is compared with month ${cur.n - 1}, and month ${cur.n + 1} begins.` });

  if (uptime?.latest) {
    const l = uptime.latest, n = uptime.days;
    done.push({ at: l.checked_at, state: l.up ? "done" : "warn", kind: "daily", title: "Daily site check", helps: HELPS.daily,
      text: l.up
        ? `${plural(n, "day")} checked. Latest: your site is up${l.ms ? ` (answered in ${(l.ms / 1000).toFixed(1)} s)` : ""}.${uptime.down ? ` It was down on ${plural(uptime.down, "day")}.` : ""}`
        : `Your site didn't open: ${downReason(l.error, l.status)}. We emailed you and will check again tomorrow.` });
  }
  scans.forEach((s, i) => {
    const prev = scans[i + 1];
    const change = prev && (prev.v ?? 1) === (s.v ?? 1) ? s.score - prev.score : null;
    done.push({ at: s.created_at, state: "done", kind: "scan", title: SCAN_TITLES[s.kind] || "Homepage scan", helps: HELPS.scan,
      text: `Homepage score ${s.score}/100${change ? ` (${change > 0 ? "+" : ""}${change})` : ""}.` });
  });
  for (const a of audits) {
    const c = parse(a.counts, {}) || {};
    const open = (c.critical || 0) + (c.high || 0) + (c.medium || 0) + (c.low || 0);
    const diff = a.resolved == null ? "" : a.resolved || a.new_count ? ` ${a.resolved} fixed and ${a.new_count} new since the previous audit.` : " No change since the previous audit.";
    done.push({ at: a.finished_at, state: "done", kind: "audit", title: a.kind === "weekly" ? "Weekly full audit" : "Full audit", href: `/report?audit=${encodeURIComponent(a.id)}`, helps: HELPS.audit,
      text: `Score ${a.score}/100. ${a.pages ? `${plural(a.pages, "page")} checked, ` : ""}${plural(open, "problem")} open.${diff}` });
    const providers = parse(a.ai_providers, null);
    if (providers?.length && !a.ai_reused && ["ok", "partial"].includes(a.ai_status)) {
      const answers = providers.reduce((n, p) => n + (p.answered || 0), 0), named = providers.reduce((n, p) => n + (p.mentioned || 0), 0);
      if (answers) done.push({ at: a.finished_at, state: "done", kind: "ai", title: "AI answers check", href: `/report?audit=${encodeURIComponent(a.id)}#ai_visibility`, helps: HELPS.ai,
        text: `Asked ${providers.length === 1 ? "an AI assistant" : plural(providers.length, "AI assistant")} your customers' questions: you were named in ${named} of ${plural(answers, "answer")}.` });
    }
  }
  for (const s of statuses) {
    if (!s.title) continue;
    const v = parse(s.verified_result, null);
    if (s.verified_at && v?.passing === true) done.push({ at: s.verified_at, state: "done", kind: "fix", title: `Checked your fix: ${s.title}`, text: "Confirmed fixed on your site.", helps: HELPS.fix });
    else if (s.verified_at && v?.passing === false) done.push({ at: s.verified_at, state: "warn", kind: "fix", title: `Checked your fix: ${s.title}`, text: "Still showing on your site. The guide shows what's left.", helps: HELPS.fix });
    else if (s.status === "done") done.push({ at: s.updated_at, state: "done", kind: "fix", title: `You marked a fix done: ${s.title}`, text: "The next full audit will confirm it.", helps: HELPS.marked });
  }
  for (const c of cps) if (c.status === "done" && c.audit_id)
    done.push({ at: c.to, state: "done", kind: "month", title: `Month ${c.n} wrapped up`, href: `/report?audit=${encodeURIComponent(c.audit_id)}`, helps: HELPS.month,
      text: `Ended at ${c.score}/100${c.change ? ` (${c.change > 0 ? "+" : ""}${c.change} on the month before)` : ""}, from ${plural(c.audits, "full audit")}.` });
  if (paid && start && win.total) done.push({ at: win.start, state: "done", kind: "start", title: `Your ${win.total} days started`, text: "Your 180-Day Pass is active.", helps: HELPS.start });

  done.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return [...next, ...done.slice(0, 25)].map(f => ({ ...f, day: dayOf(f.at) }));
}

// ─── loader ───────────────────────────────────────────────────────────────────

export async function loadJourney(db, user, site, now = Date.now(), full = true) {
  const win = journeyWindow(user, site, now);
  const paid = win.plan !== "free";
  const q = (sql, ...args) => db.prepare(sql).bind(...args);

  const [auditList, current, latestAudit, scans, statusRows, upAgg, upLatest, upDays] = await Promise.all([
    paid ? q(`SELECT id, kind, score, created_at, finished_at,
        json_extract(summary, '$.score_version') AS score_version, json_extract(summary, '$.pages.crawled') AS pages,
        json_extract(summary, '$.counts') AS counts,
        json_array_length(json_extract(summary, '$.diff.resolved')) AS resolved, json_array_length(json_extract(summary, '$.diff.new')) AS new_count,
        json_extract(modules, '$.ai_visibility.status') AS ai_status, json_extract(modules, '$.ai_visibility.reused') AS ai_reused,
        json_extract(modules, '$.ai_visibility.data.providers') AS ai_providers
      FROM audits WHERE site_id = ? AND status = 'complete' AND json_extract(summary, '$.blocked') IS NULL AND finished_at >= ? ORDER BY finished_at`, site.id, win.start).all().then(r => r.results) : [],
    q("SELECT id, status, stage, pages_crawled, page_limit, created_at FROM audits WHERE site_id = ? ORDER BY created_at DESC LIMIT 1", site.id).first(),
    paid ? q(`SELECT id, score, finished_at, summary, modules, json_extract(summary, '$.score_version') AS score_version,
        json_extract(state, '$.collected.origin') AS origin FROM audits WHERE site_id = ? AND status = 'complete' ORDER BY finished_at DESC LIMIT 1`, site.id).first() : null,
    q(`SELECT kind, score, created_at, json_extract(details, '$.score_version') AS v FROM scans WHERE site_id = ? ORDER BY created_at DESC LIMIT 9`, site.id).all().then(r => r.results),
    q(`SELECT fs.fingerprint, fs.status, fs.verified_at, fs.verified_result, fs.updated_at,
        (SELECT f.title FROM findings f WHERE f.site_id = fs.site_id AND f.fingerprint = fs.fingerprint ORDER BY f.created_at DESC LIMIT 1) AS title
      FROM finding_status fs WHERE fs.site_id = ?`, site.id).all().then(r => r.results),
    paid ? q("SELECT COUNT(*) AS n, SUM(CASE WHEN up = 0 THEN 1 ELSE 0 END) AS down FROM uptime_checks WHERE site_id = ? AND day >= ?", site.id, win.start.slice(0, 10)).first() : null,
    paid ? q("SELECT day, up, status, ms, error, details, checked_at FROM uptime_checks WHERE site_id = ? ORDER BY day DESC LIMIT 1", site.id).first() : null,
    paid ? q("SELECT day, up FROM uptime_checks WHERE site_id = ? AND day >= ? ORDER BY day", site.id, win.start.slice(0, 10)).all().then(r => r.results) : [],
  ]);

  // Tasks: from the latest full audit when there is one, otherwise from the latest homepage scan.
  let tasks, fixed = [], summary = null, ai = null, advice = null;
  if (latestAudit) {
    summary = parse(latestAudit.summary, {});
    const [findings, gone] = await Promise.all([
      q("SELECT * FROM findings WHERE audit_id = ?", latestAudit.id).all().then(r => r.results),
      // Problems an earlier audit in this plan found that the latest one no longer does: fixed.
      q(`SELECT f.fingerprint, MAX(f.title) AS title, MAX(a.finished_at) AS last_seen FROM findings f JOIN audits a ON a.id = f.audit_id
        WHERE f.site_id = ? AND a.status = 'complete' AND a.finished_at >= ? AND a.id != ? AND f.severity != 'info'
          AND f.fingerprint NOT IN (SELECT fingerprint FROM findings WHERE audit_id = ?)
        GROUP BY f.fingerprint`, site.id, win.start, latestAudit.id, latestAudit.id).all().then(r => r.results),
    ]);
    const org = organizationalDomain(site.hostname) || site.hostname;
    tasks = auditTasks({ summary, findings, statuses: statusRows, askedAt: parse(latestAudit.modules, {}).ai_advice?.fetched_at, ctx: { host: site.hostname, org, origin: latestAudit.origin || `https://${site.hostname}` } });
    fixed = gone.map(g => ({ fingerprint: g.fingerprint, title: g.title, how: "audit", at: latestAudit.finished_at }));
    const modules = parse(latestAudit.modules, {});
    ai = aiFromAudit(modules.ai_visibility);
    advice = modules.ai_advice?.status === "ok" ? modules.ai_advice.data : null;
  } else {
    const latestScan = await q("SELECT * FROM scans WHERE site_id = ? ORDER BY created_at DESC LIMIT 1", site.id).first();
    tasks = scanTasks(latestScan, site.hostname, full);
  }
  if (!ai?.recommends) {
    const free = await q("SELECT ai, created_at FROM free_scans WHERE hostname = ? AND ai IS NOT NULL ORDER BY created_at DESC LIMIT 1", site.hostname).first();
    ai = aiFromFreeCheck(free) || ai || { status: "none", knows: null, recommends: null, questions: [] };
  }

  const todo = mergeSpeed(tasks.filter(t => t.progress === "open"));
  const open = [...new Set([...monthTasks(todo, NEXT_TASKS), ...todo])];
  const markedDone = tasks.filter(t => t.progress === "done")
    .map(t => ({ fingerprint: t.fingerprint, title: t.title, how: t.verified?.passing === true ? "verified" : "marked", at: t.verified?.at || null }));
  const doneList = [...markedDone, ...fixed];

  // Health: the full audit's score when there is one, else the homepage scan's.
  const lastScans = scans.slice(0, 2);
  const prevAudit = auditList.length > 1 ? auditList.at(-2) : null;
  const newer = (now, before) => (before ?? 1) < (now ?? 1); // scored with checks the one before it didn't have
  const health = latestAudit
    ? { score: latestAudit.score, source: "audit", at: latestAudit.finished_at,
        change: prevAudit && (prevAudit.score_version ?? 1) === (latestAudit.score_version ?? 1) && auditList.at(-1)?.id === latestAudit.id ? latestAudit.score - prevAudit.score : null,
        new_checks: !!prevAudit && newer(latestAudit.score_version, prevAudit.score_version) }
    : lastScans[0] ? { score: lastScans[0].score, source: "scan", at: lastScans[0].created_at,
        change: lastScans[1] && (lastScans[1].v ?? 1) === (lastScans[0].v ?? 1) ? lastScans[0].score - lastScans[1].score : null,
        new_checks: !!lastScans[1] && newer(lastScans[0].v, lastScans[1].v) }
    : null;

  let progress;
  if (latestAudit) progress = { kind: "fixes", done: doneList.length, total: doneList.length + open.length };
  else {
    const s = scans[0] ? await q("SELECT checks_count, issues_count FROM scans WHERE site_id = ? ORDER BY created_at DESC LIMIT 1", site.id).first() : null;
    progress = s ? { kind: "checks", done: s.checks_count - s.issues_count, total: s.checks_count } : null;
  }

  // The plan calendar: which plan days had a daily check, a down day or a full audit.
  const startDay = Date.parse(win.start.slice(0, 10) + "T00:00:00Z");
  const planDay = t => Math.floor((Date.parse(String(t).length === 10 ? t + "T00:00:00Z" : t) - startDay) / DAY) + 1;
  const calendar = paid ? {
    checked: upDays.map(d => planDay(d.day)).filter(d => d >= 1),
    down: upDays.filter(d => !d.up).map(d => planDay(d.day)).filter(d => d >= 1),
    audits: [...new Set(auditList.map(a => planDay(a.finished_at)).filter(d => d >= 1))],
  } : null;
  const cps = checkpoints(win, auditList, now);
  const aiOf = id => q("SELECT json_extract(modules, '$.ai_visibility') AS m FROM audits WHERE id = ?", id).first().then(r => parse(r?.m, null));
  const [firstAi, lastAi] = auditList.length ? await Promise.all([aiOf(auditList[0].id), auditList.length > 1 ? aiOf(auditList.at(-1).id) : null]) : [];
  const roadmapNow = summary?.roadmap?.find(s => s.status === "current") || summary?.roadmap?.[0];

  return {
    journey: { plan: win.plan, plan_label: PLANS[win.plan].label, day: win.day, total: win.total, start: win.start, end: win.end,
      hostname: site.hostname, brand: site.brand || null },
    rings: { health, knows: ai.knows, recommends: ai.recommends, progress },
    ai,
    advice: advice && { by_name: advice.by_name, namesake: advice.namesake || null, wrong_facts: advice.wrong_facts, missing_facts: advice.missing_facts, rivals: advice.rivals },
    since: sinceStart({ audits: auditList, firstAi, lastAi, done: doneList }),
    checkpoints: cps,
    calendar,
    uptime: upLatest ? { ...upLatest, details: parse(upLatest.details, null), days: upAgg?.n || 0, down: upAgg?.down || 0 } : null,
    tasks: { source: latestAudit ? "audit" : "scan", next: open.slice(0, NEXT_TASKS), later: open.slice(NEXT_TASKS), done: doneList.slice(0, 30), done_count: doneList.length },
    audit: {
      latest: latestAudit ? { id: latestAudit.id, score: latestAudit.score, finished_at: latestAudit.finished_at } : null,
      current: current && ["queued", "running"].includes(current.status) ? current : null,
      ever: !!current,
      summary: summary?.executive_summary || null,
      summary_source: summary?.executive_summary_source || null,
      focus: roadmapNow ? roadmapNow.focus || roadmapNow.theme || null : null,
    },
    feed: buildFeed({ win, scans: scans.slice(0, 8), audits: auditList.slice(-8), current, statuses: statusRows,
      uptime: upLatest ? { latest: upLatest, days: upAgg?.n || 0, down: upAgg?.down || 0 } : null, cps, now }),
  };
}
