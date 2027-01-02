/**
 * The final report: one short PDF an owner can read and a web developer can work from. Page 1 says where the site
 * stands and lists the fixes in order; after that, one block per fix with what's wrong, the steps and the code.
 * Used for the free check (email attachment and download) and for full audits (report page and Monday email).
 */
import PDFDocument from "pdfkit";
import { fileURLToPath } from "node:url";
import { presentFinding, SEVERITY_RANK, CATEGORIES } from "./catalog.js";
import { diffFindings, priorityRank, monthTasks, mergeSpeed, adviceDone, ADVICE_CHECKS } from "./analysis.js";
import { goalCounts, PROOF } from "./evidence.js";
import { rankings } from "./rankings.js";
import { journeyWindow } from "./journey.js";
import { organizationalDomain } from "./domain.js";
import { PRICE_TOKENS } from "./plans.js";

const font = name => fileURLToPath(new URL(`./report-fonts/${name}`, import.meta.url));
const FONTS = { body: font("NotoSans-Regular.ttf"), bold: font("NotoSans-Bold.ttf"), mono: font("NotoSansMono-Regular.ttf"), hindi: font("NotoSansDevanagari-Regular.ttf") };
const C = { ink: "#0f1720", text: "#334155", muted: "#64748b", line: "#dbe2ea", blue: "#3046d9", orange: "#c2410c", navy: "#0f172e", code: "#eef2f7" };
const SEV = { critical: ["Critical", "#b91c1c"], high: ["High", "#c2410c"], medium: ["Medium", "#a16207"], low: ["Low", "#475569"] };
const W = 595.28, H = 841.89, M = 48, INNER = W - 2 * M, BOTTOM = H - 58;
const WHERE = { ai_outreach: "Outside your website" };
const DETAILED = 15, MAX_ITEMS = 6, MAX_CODE_LINES = 80;

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ─── what goes in ─────────────────────────────────────────────────────────────

/** The white-label brand for an account's PDF reports: { name, logo } (logo: a JPEG data URL or null), or null. */
export async function agencyBrand(db, userId) {
  const b = await db.prepare("SELECT name, logo FROM agency_brands WHERE user_id = ?").bind(userId).first();
  return b?.name ? b : null;
}

/** What a free scan keeps so its report can be made later (free_scans.report): only what the fixes are built from. */
export function reportFindings(scan) {
  const order = new Map(scan.issues.map((x, i) => [x.id, i]));
  return scan.findings.filter(f => SEV[f.severity])
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || (order.get(a.check_id) ?? 999) - (order.get(b.check_id) ?? 999))
    .slice(0, 40)
    .map(({ check_id, category, severity, title, subject, evidence, items, data }) =>
      ({ check_id, category, severity, title, subject, evidence, items: items?.slice(0, 30) ?? null, data: data ?? null }));
}

const present = (findings, host, origin) => {
  const ctx = { host, org: organizationalDomain(host) || host, origin: origin || `https://${host}` };
  return findings.map(f => presentFinding(f, ctx));
};

/** What isn't paid for shows every problem, with the steps and code of the first 3 only. */
export const FREE_FIXES = 3;
const lockRest = findings => findings.map((f, i) => (i < FREE_FIXES ? f : { ...f, steps: [], code: null, verify: null, locked: true }));

/** The dashboard's report for a site without a full audit yet: its latest homepage scan (a scans row) and free AI check. */
export function scanReportInput(hostname, scan, ai, full = false) {
  const findings = parse(scan.details, {})?.findings;
  return freeReportInput({ hostname, created_at: scan.created_at, score: scan.score, ai,
    report: JSON.stringify(Array.isArray(findings) ? reportFindings({ issues: parse(scan.issues, []), findings }) : []) }, full);
}

/** The report of a free check, from its free_scans row. `full`: every fix, for a paid, admin or test account. */
export function freeReportInput(row, full = false) {
  const ai = parse(row.ai, null), saved = parse(row.report, []);
  const others = (ai?.providers || []).filter(p => !p.error);
  const samples = ai?.samples || 1, hits = ai ? ai.mentioned_in ?? (ai.mentioned ? 1 : 0) : 0;
  return {
    kind: "free", full: !!full, site: row.hostname, date: row.created_at, score: row.score, scope: "homepage",
    ai: ai?.question ? {
      asked: samples + others.length, named: hits + others.filter(p => p.mentioned).length, question: ai.question,
      rivals: [...(ai.recommendations || []), ...(ai.web_names || [])].filter(x => !x.is_you).map(x => x.name),
    } : null,
    findings: full ? present(saved, row.hostname) : lockRest(present(saved, row.hostname)),
  };
}

/**
 * The report of a finished full audit, or null. Fixes marked ignored, or marked done since this audit started, are
 * left out; one marked done earlier that this audit still found stays in. `since`: when the owner last got a report,
 * so the progress compares with what that one said (default: the audit before this one).
 */
export async function auditReportInput(db, auditId, { since = null } = {}) {
  const a = await db.prepare(`SELECT a.id, a.site_id, a.score, a.scores, a.created_at, a.finished_at, a.modules, a.summary, s.hostname, s.user_id,
    CASE WHEN json_valid(a.state) THEN json_extract(a.state, '$.collected.origin') END AS origin
    FROM audits a JOIN sites s ON s.id = a.site_id WHERE a.id = ? AND a.status = 'complete'`).bind(auditId).first();
  if (!a) return null;
  const [user, site, { results: rows }, { results: marks }] = await Promise.all([
    db.prepare("SELECT * FROM users WHERE id = ?").bind(a.user_id).first(),
    db.prepare("SELECT * FROM sites WHERE id = ?").bind(a.site_id).first(),
    db.prepare("SELECT * FROM findings WHERE audit_id = ?").bind(a.id).all(),
    db.prepare("SELECT fingerprint, status, updated_at, verified_at FROM finding_status WHERE site_id = ? AND status IN ('done', 'ignored')").bind(a.site_id).all(),
  ]);
  const modules = parse(a.modules, {}), asked = modules.ai_advice?.fetched_at;
  const before = m => ADVICE.has(m.fingerprint.split("|")[0]) ? m.status === "done" && !adviceDone(m.fingerprint, m.updated_at, asked) : m.status === "done" && m.updated_at < a.created_at && !(m.verified_at >= a.created_at);
  const closed = new Set(marks.filter(m => !before(m)).map(m => m.fingerprint)), claimed = new Set(marks.filter(before).map(m => m.fingerprint));
  const summary = parse(a.summary, {});
  const findings = rows.filter(r => (SEV[r.severity] || ADVICE.has(r.check_id) || IDEAS.has(r.check_id)) && !closed.has(r.fingerprint))
    .map(r => ({ ...parse(r.data, {}), check_id: r.check_id, category: r.category, severity: r.severity, title: r.title, subject: r.subject, fingerprint: r.fingerprint }));
  const win = journeyWindow(user, site, Date.parse(a.finished_at));
  const progress = await auditProgress(db, a, summary, rows, closed, claimed, since);
  const brand = await agencyBrand(db, a.user_id);
  return { ...auditInput({ progress, summary, advice: modules.ai_advice, aiChange: await aiChange(db, a, modules, since), prepared: brand ? null : user.name || null,
    when: win.total ? `Month ${Math.ceil(win.day / 30)} of ${Math.ceil(win.total / 30)}  ·  Day ${win.day} of ${win.total}` : null, site: a.hostname, date: a.finished_at, score: a.score, origin: a.origin, findings,
    pages: summary.pages?.crawled, blocked: summary.blocked || null, vis: modules.ai_visibility, ranks: rankings(modules, parse(site.keywords, [])), searches: modules.google_searches, keywords: parse(site.keywords, []), areas: parse(a.scores, null) }), brand };
}

/** What changed since the report before this one: { since, score, change, fixed, added, still }, or null when there's none. */
async function auditProgress(db, a, summary, rows, closed, claimed, since) {
  if (summary.blocked) return null; // the pages couldn't be read, so nothing on them can be called fixed
  const earlier = "SELECT id, score, summary, finished_at FROM audits WHERE site_id = ? AND status = 'complete' AND json_extract(summary, '$.blocked') IS NULL AND finished_at < ?";
  const prev = (since && await db.prepare(`${earlier} AND finished_at <= ? ORDER BY finished_at DESC LIMIT 1`).bind(a.site_id, a.finished_at, since).first())
    // No audit before the last report (a new customer's first weeks): compare with their first one.
    || await db.prepare(`${earlier} ORDER BY finished_at ${since ? "ASC" : "DESC"} LIMIT 1`).bind(a.site_id, a.finished_at).first();
  if (!prev) return null;
  const version = parse(prev.summary, {}).score_version ?? 1, unmeasured = new Set(summary.unmeasured || []);
  const { results: old } = await db.prepare("SELECT fingerprint, check_id, title, severity FROM findings WHERE audit_id = ?").bind(prev.id).all();
  const diff = diffFindings(rows, old.filter(f => !unmeasured.has(f.check_id)), version), known = new Set(old.map(f => f.fingerprint));
  const titles = list => list.filter(f => SEV[f.severity]).sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity]).map(f => f.title);
  return {
    since: prev.finished_at, change: version === (summary.score_version ?? 1) && prev.score != null ? a.score - prev.score : null,
    fixed: titles(diff.resolved), added: titles(diff.new.filter(f => !known.has(f.fingerprint) && !closed.has(f.fingerprint))),
    still: titles(rows.filter(f => claimed.has(f.fingerprint))),
  };
}

/**
 * What changed in AI's answers since the check before this one, or null. Only answers to the same questions are compared.
 * { since, named: [before, now], asked: [before, now], wrong: [before, now] | null, sent: [websites the owner wrote to] }
 */
async function aiChange(db, a, modules, since) {
  const vis = modules.ai_visibility;
  if (!COUNTED.has(vis?.status) || !vis.fetched_at) return null;
  const { results } = await db.prepare(`SELECT json_extract(modules, '$.ai_visibility') AS vis, json_extract(modules, '$.ai_advice') AS advice FROM audits
    WHERE site_id = ? AND status = 'complete' AND finished_at < ? AND json_valid(modules) ORDER BY finished_at DESC LIMIT 12`).bind(a.site_id, a.finished_at).all();
  const olds = results.map(r => ({ vis: parse(r.vis, null), advice: parse(r.advice, null) }));
  const old = olds.find(o => COUNTED.has(o.vis?.status) && o.vis.fetched_at < vis.fetched_at);
  if (!old || old.vis.inputs !== vis.inputs) return null;
  // Already told in an earlier report: a weekly report repeats the month's answers, not the month's news.
  if (since && vis.fetched_at <= since) return null;
  const { results: sent } = await db.prepare(`SELECT fingerprint FROM finding_status WHERE site_id = ? AND status = 'done' AND fingerprint LIKE 'ai_outreach|%' AND updated_at >= ?`)
    .bind(a.site_id, old.vis.fetched_at).all();
  const was = count(old.vis), is = count(vis), wrong = [old.advice, modules.ai_advice].map(m => (m?.status === "ok" && m.data.by_name && !m.data.namesake ? m.data.wrong_facts.length : null));
  return { since: old.vis.fetched_at, named: [was.named, is.named], asked: [was.asked, is.asked], wrong: wrong.includes(null) ? null : wrong, sent: sent.map(s => s.fingerprint.split("|")[1]) };
}
const ADVICE = new Set(ADVICE_CHECKS);
/** Ideas for the text of the pages: shown after the fixes, never counted as a problem. */
const IDEAS = new Set(["answers_short", "facts_backed"]);
const COUNTED = new Set(["ok", "partial"]);
const count = vis => {
  const qs = (vis.data?.questions || []).filter(q => !q.brand_question && q.answered);
  return { qs, asked: qs.reduce((n, q) => n + q.answered, 0), named: qs.reduce((n, q) => n + q.mentions, 0) };
};

/** Why there are no Google positions to draw: { text, connect } (`connect`: the owner can switch them on). */
function noGoogle(m) {
  if (m?.status === "ok") return { text: "Google hasn't shown your website in any search in the last 28 days. New websites often need a few weeks.", connect: false };
  if (/didn't answer/.test(m?.message || "")) return { text: m.message, connect: false };
  return { text: "Not measured yet. Your positions come from Google Search Console, a free Google tool, and it isn't connected to your account. We never guess a position.", connect: true };
}

/** The score of each area that was measured, best first: what's already fine is part of the report too. */
const AREAS = scores => Object.entries(CATEGORIES).filter(([, c]) => c.weight).map(([id, c]) => ({ label: c.label, score: scores?.[id]?.score })).filter(a => Number.isFinite(a.score)).sort((a, b) => b.score - a.score);

/** The next goal for the website health score: the same steps as the online report. */
const nextScore = n => (n >= 90 ? n : n >= 75 ? 90 : n >= 45 ? 75 : 45);

/** The same, from data already loaded (also used for the public sample). */
export function auditInput({ site, date, score, origin, findings, pages, vis, progress = null, summary = {}, advice = null, aiChange = null, prepared = null, when = null, blocked = null, ranks = null, searches = null, keywords = [], areas = null }) {
  const { qs, asked, named } = count(COUNTED.has(vis?.status) ? vis : {}), rank = priorityRank(summary), at = f => rank.get(f.fingerprint) ?? 1e6;
  const why = new Map((summary.top_priorities || []).map(p => [p.fingerprint, p.why_first]));
  const ideas = present(findings.filter(f => IDEAS.has(f.check_id)), site, origin);
  findings = findings.filter(f => !IDEAS.has(f.check_id));
  const all = mergeSpeed(present(findings.sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] || (y.weight || 0) - (x.weight || 0)), site, origin))
    .map(f => ({ ...f, first: why.get(f.fingerprint) || null }));
  const tasks = monthTasks([...all].sort((x, y) => at(x) - at(y)));
  return {
    kind: "audit", site, date, score, progress, aiChange, prepared, when, tasks, blocked, summary: summary.executive_summary || null,
    advice: advice?.status === "ok" ? { ...advice.data, at: advice.fetched_at } : null, scope: pages ? plural(pages, "page") : "website",
    ai: qs.length ? {
      asked, named, question: qs[0].question, more: qs.length - 1, assistants: (vis.data.providers || []).filter(p => p.answered !== 0).length, rivals: (vis.data.alternatives || []).map(x => x.name),
    } : null,
    findings: all.filter(f => !ADVICE.has(f.check_id)), merged: all.length < findings.length, ideas, ranks: ranks || { google: null, ai: null }, areas: summary.blocked ? [] : AREAS(areas), noGoogle: ranks?.google ? null : noGoogle(searches), keywords,
  };
}

export const reportFilename = (site, brand = null) => `${brand ? "" : "heyranks-"}report-${String(site).replace(/^www\./, "").replace(/[^a-z0-9.-]/gi, "-")}.pdf`;

// ─── drawing ──────────────────────────────────────────────────────────────────

// The logo mark (assets/logo-mark.svg), as shapes: [path, gradient x1 y1 x2 y2, stops].
const LOGO = [
  ["M0 340 340 0 680 340 603 417 340 154 0 494Z", [40, 494, 420, 60], [[0, "#8b5cf6"], [0.45, "#3d5afe"], [1, "#00e5ff"]]],
  ["M510 624 595 539 680 624 680 794Z", [510, 539, 680, 794], [[0, "#3d5afe"], [1, "#00d4ff"]]],
  ["M0 640 170 470 340 640 660 320 680 340 680 452 340 794 170 624 0 794Z", [0, 794, 680, 320], [[0, "#8b5cf6"], [0.4, "#3d5afe"], [1, "#00e5ff"]]],
  ["M340 249C352 337 400 385 488 397 400 409 352 457 340 545 328 457 280 409 192 397 280 385 328 337 340 249Z", [192, 545, 488, 249], [[0.28, "#8b5cf6"], [0.5, "#3d6bff"], [0.72, "#22e1ff"]]],
];
function logo(doc, x, y, height, flat = null) {
  doc.save().translate(x, y).scale(height / 794);
  for (const [path, [x1, y1, x2, y2], stops] of LOGO) {
    if (flat) { doc.path(path).fill(flat); continue; }
    const g = doc.linearGradient(x1, y1, x2, y2);
    for (const [at, color] of stops) g.stop(at, color);
    doc.path(path).fill(g);
  }
  doc.restore();
}

/** The report as a PDF (Buffer). `input.brand`: a white-label partner's name and logo, shown in place of ours. */
export function reportPdf(input) {
  const brand = input.brand || null, by = brand?.name || "HeyRanks";
  const doc = new PDFDocument({ size: "A4", margin: 0, font: FONTS.body, bufferPages: true, lang: "en",
    info: { Title: `Website and AI report for ${input.site}`, Author: by, Creator: by } });
  const chunks = [], finished = new Promise((ok, fail) => doc.on("data", c => chunks.push(c)).on("end", () => ok(Buffer.concat(chunks))).on("error", fail));
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
  let y = 0;
  let brandLogo = null;
  if (brand?.logo) try { brandLogo = doc.openImage(Buffer.from(brand.logo.split(",")[1], "base64")); } catch { /* the name is shown instead */ }

  // Page text comes from websites: keep only what the fonts can draw (emoji and scripts we have no font for are left out).
  const hindi = /[\u0900-\u097F]/;
  const glyphs = name => { doc.font(name); return doc._font.font; };
  const sets = { body: glyphs("body"), mono: glyphs("mono"), hindi: glyphs("hindi") };
  const clean = (s, name) => {
    const set = sets[name === "bold" ? "body" : name];
    return [...String(s ?? "").replace(/\t/g, "  ").replace(/\r/g, "").replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/→/g, "->").replace(/←/g, "<-")]
      .filter(c => c === "\n" || (hindi.test(c) ? sets.hindi : set).hasGlyphForCodePoint(c.codePointAt(0))).join("");
  };
  const use = (s, name, size) => doc.font(name).fontSize(size);
  /** doc.text, switching font for the Hindi parts of a line. */
  function put(s, x, top, opts, name) {
    if (!hindi.test(s)) return doc.text(s, x, top, opts);
    const runs = s.match(/[\u0900-\u097F]+(?:[ ]+[\u0900-\u097F]+)*|[^\u0900-\u097F]+/g);
    runs.forEach((run, i) => {
      doc.font(hindi.test(run) ? "hindi" : name);
      const o = { ...opts, continued: i < runs.length - 1 };
      i ? doc.text(run, o) : doc.text(run, x, top, o);
    });
    doc.font(name);
  }
  /** Writes text at y, over as many pages as it needs, and moves y below it. */
  function write(raw, { x = M, width = INNER - (x - M), name = "body", size = 9.5, color = C.text, gap = 2.5, after = 0 } = {}) {
    const s = clean(raw, name);
    if (!s.trim()) return;
    use(s, name, size);
    const h = doc.heightOfString(s, { width, lineGap: gap });
    if (y + h > BOTTOM) {
      if (h < 200) newPage();
      else { // longer than a corner of a page: split it by words
        const words = s.split(/(?<=\s)/); let part = "";
        for (const w of words) { if (y + doc.heightOfString(part + w, { width, lineGap: gap }) > BOTTOM && part) { doc.fillColor(color); put(part, x, y, { width, lineGap: gap }, name); newPage(); use(s, name, size); part = ""; } part += w; }
        doc.fillColor(color); put(part, x, y, { width, lineGap: gap }, name); y += doc.heightOfString(part, { width, lineGap: gap }) + after;
        return;
      }
      use(s, name, size);
    }
    doc.fillColor(color); put(s, x, y, { width, lineGap: gap }, name);
    y += h + after;
  }
  const one = (raw, x, top, { name = "body", size = 9.5, color = C.text, width = INNER, align = "left" } = {}) => {
    const s = clean(raw, name); use(s, name, size);
    doc.fillColor(color);
    if (hindi.test(s)) return put(s, x, top, { width, lineBreak: false }, name);
    doc.text(s, x, top, { width, align, lineBreak: false, ellipsis: true, height: size * 1.5 });
  };
  const watermark = () => {
    if (brand) return;
    doc.save().opacity(0.04); logo(doc, W / 2 - 168, H / 2 - 190, 380, C.blue); doc.restore();
  };
  function newPage() {
    doc.addPage(); watermark();
    if (brandLogo) doc.image(brandLogo, M, 18, { fit: [150, 22], valign: "center" });
    else { if (!brand) logo(doc, M, 24, 15); one(by, brand ? M : M + 19, 24, { name: "bold", size: 10, color: C.ink, width: INNER / 2 }); }
    one(input.site, M, 25, { size: 8.5, color: C.muted, align: "right" });
    doc.moveTo(M, 46).lineTo(W - M, 46).lineWidth(0.6).stroke(C.line);
    y = 62;
  }
  const need = h => { if (y + h > BOTTOM) newPage(); };
  const dayMonth = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  /** The largest size, up to `size`, at which `s` fits on one line. */
  const fit = (s, size) => { use("", "bold", size); return Math.max(9, Math.min(size, size * INNER / doc.widthOfString(clean(s, "bold")))); };
  const heading = t => { need(70); write(t, { name: "bold", size: 14, color: C.ink, after: 6 }); };
  const label = t => { need(34); write(t, { name: "bold", size: 8.8, color: C.ink, after: 1.5 }); };
  function chip(severity, x, top) {
    const [text, color] = SEV[severity]; doc.font("bold").fontSize(7.8);
    const w = doc.widthOfString(text) + 12;
    doc.save().roundedRect(x, top, w, 14, 7).fill(color).restore();
    one(text, x + 6, top + 1.6, { name: "bold", size: 7.8, color: "#ffffff", width: w });
    return w;
  }
  function code(raw) {
    const size = 7.6, pad = 8; doc.font("mono").fontSize(size);
    const per = Math.floor((INNER - 2 * pad) / doc.widthOfString("0"));
    const all = clean(raw, "mono").replace(/\n+$/, "").split("\n"), lines = [];
    for (let l of all.slice(0, MAX_CODE_LINES)) {
      while (l.length > per) { const at = l.lastIndexOf(" ", per); const cut = at > per * 0.5 ? at + 1 : per; lines.push(l.slice(0, cut)); l = l.slice(cut); }
      lines.push(l);
    }
    if (all.length > MAX_CODE_LINES) lines.push(`… ${all.length - MAX_CODE_LINES} more lines`);
    const step = 10.6;
    if (lines.length * step + 14 < 260) need(lines.length * step + 14);
    let i = 0;
    while (i < lines.length) {
      need(step * 3 + 12);
      const n = Math.min(lines.length - i, Math.max(1, Math.floor((BOTTOM - y - 12) / step))), h = n * step + 12;
      doc.save().opacity(0.75).roundedRect(M, y, INNER, h, 5).fill(C.code).restore();
      for (let k = 0; k < n; k++) { const s = lines[i + k]; use(s, "mono", size); doc.fillColor("#1e293b"); put(s || " ", M + pad, y + 6 + k * step, { lineBreak: false }, "mono"); }
      y += h + 6; i += n;
    }
  }

  /** A page with the position in each search and AI question now, and the next target. Filled = measured, outlined = target. */
  function positions({ google: g, ai }) {
    newPage();
    write("Your positions and targets", { name: "bold", size: 18, color: C.ink, after: 3 });
    write("Where you stand today, and the next step to aim for.", { size: 9, color: C.muted, after: 10 });
    if (input.score != null) {
      const next = nextScore(input.score);
      heading(`Website health: ${input.score} of 100 now, ${next === input.score ? "keep it" : `target ${next}`}`);
      doc.roundedRect(M, y, INNER, 10, 5).fill("#e8edf3");
      doc.roundedRect(M, y, Math.max(10, INNER * input.score / 100), 10, 5).fill(C.orange);
      if (next !== input.score) { const x = M + INNER * next / 100; doc.moveTo(x, y - 3).lineTo(x, y + 13).lineWidth(2).stroke(C.ink); }
      y += 28;
    }
    if (g) googlePositions(g); else {
      const { text, connect } = input.noGoogle || noGoogle(null), words = (input.keywords || []).slice(0, 5);
      heading("Your position in each Google search");
      write(brand && connect ? `Not measured yet. Positions come from Google Search Console, a free Google tool. Ask ${by} to connect it.` : text, { after: 5 });
      if (connect && !brand) {
        ["Open heyranks.com/dashboard and log in.", "Under “Your Google searches”, press “Connect Google Search Console” and choose your Google account.",
          `Your next report then shows a graph here with your position now and the next target for each search${words.length ? `, such as ${words.map(w => `“${w}”`).join(", ")}` : ""}.`]
          .forEach((t, i) => write(`${i + 1}.  ${t}`, { x: M + 6, after: 2 }));
        need(18); const top = y; write("Connect it now", { name: "bold", size: 9.2, color: C.blue, after: 4 }); doc.link(M, top, 100, y - top, "https://www.heyranks.com/dashboard");
      }
      y += 10;
    }
    if (ai) aiPositions(ai); else {
      heading("Your place in AI answers");
      write("We couldn't get answers from an AI assistant for this report, so there is nothing to show here. Your next AI check fills this in.", { after: 8 });
    }
    if (input.areas?.length > 1) {
      const rows = Math.ceil(input.areas.length / 3), cw = (INNER - 44) / 3;
      y += 6; need(28 + rows * 27);
      write("Your score in each area", { name: "bold", size: 14, color: C.ink, after: 6 });
      const top = y;
      input.areas.forEach((a, i) => {
        const x = M + Math.floor(i / rows) * (cw + 22), at = top + (i % rows) * 27;
        one(a.label, x, at, { size: 9, color: C.ink, width: cw - 30 });
        one(`${a.score}`, x, at, { name: "bold", size: 9, color: C.ink, width: cw, align: "right" });
        doc.roundedRect(x, at + 14, cw, 6, 2).fill("#e8edf3");
        doc.roundedRect(x, at + 14, Math.max(4, cw * a.score / 100), 6, 2).fill(a.score >= 75 ? "#15803d" : a.score >= 45 ? "#d97706" : "#b91c1c");
      });
      y = top + rows * 27;
    }
  }
  function googlePositions(g) {
    write(`${g.average ? `Average positions from Google Search Console, ${dayMonth(g.start)} to ${dayMonth(g.end)}${/\.example$/.test(input.site) ? " (made up for this sample; yours appear once you connect your free Search Console account)" : ""}.` : `Positions measured by ${g.source} on ${dayMonth(g.at)}.`} Position 1 is the top of Google.`, { size: 9, color: C.muted, after: 10 });
    heading(`On page 1 of Google: ${g.page_one.now} of ${plural(g.page_one.of, "search", "searches")} now, target ${g.page_one.target}`);
    const X = M + 168, TW = 236, zone = TW / g.zones.length, mark = (x, top, full) => { doc.circle(x, top, 5).lineWidth(1.8); full ? doc.fillAndStroke(C.orange, C.orange) : doc.fillAndStroke("#ffffff", C.orange); };
    mark(M + 6, y + 7, true); one("Your position now", M + 16, y, { size: 9 });
    mark(M + 116, y + 7, false); one("Next target", M + 126, y, { size: 9 });
    y += 20;
    const head = () => {
      g.zones.forEach((z, i) => one(z, X + i * zone, y, { size: 6.8, color: C.muted, width: zone, align: "center" }));
      one("Now", X + TW + 8, y, { size: 8, color: C.muted, width: 36, align: "right" }); one("Target", X + TW + 46, y, { size: 8, color: C.muted, width: 48, align: "right" });
      y += 13;
    };
    head();
    for (const r of g.rows) {
      if (y + 27 > BOTTOM) { newPage(); head(); }
      const mid = y + 13;
      g.zones.forEach((_, i) => doc.rect(X + i * zone, y, zone, 26).fill(i % 2 ? "#eef2f7" : "#f8fafc"));
      doc.moveTo(M, y + 26).lineTo(W - M, y + 26).lineWidth(0.5).stroke(C.line);
      one(r.query, M, y + 6, { name: r.main ? "bold" : "body", size: 9, color: C.ink, width: 160 });
      const at = p => X + TW * p / 100;
      if (!r.keep) { doc.moveTo(at(r.now_at), mid).lineTo(at(r.target_at), mid).lineWidth(1.4).stroke(C.orange); mark(at(r.target_at), mid, false); }
      mark(at(r.now_at), mid, true);
      one(g.average ? r.now.toFixed(1).replace(/\.0$/, "") : r.now, X + TW + 8, y + 6, { name: "bold", size: 9.5, color: C.ink, width: 36, align: "right" });
      one(r.keep ? "Keep" : r.target, X + TW + 46, y + 6, { name: "bold", size: 9.5, color: C.ink, width: 48, align: "right" });
      y += 26;
    }
    y += 8;
    write("A target is the next step up: page 2, then page 1, then the top 3. It's a goal to work towards, not a promise. Nobody can guarantee a position on Google.", { size: 8.5, color: C.muted, after: 14 });
  }
  function aiPositions(ai) {
    need(80 + ai.rows.length * 24);
    heading(`Named by AI: ${ai.total.now} of ${plural(ai.total.of, "answer")} now, target ${ai.total.target}`);
    write("Each box is one answer. Filled: it names you now. Outlined: the next target.", { size: 9, color: C.muted, after: 5 });
    for (const r of ai.rows) {
      need(24);
      one(r.question, M, y + 3, { size: 9, color: C.ink, width: 270 });
      const w = Math.min(28, 110 / r.of);
      for (let i = 0; i < r.of; i++) {
        doc.roundedRect(M + 282 + i * w, y + 4, w - 4, 11, 2).lineWidth(1.4);
        i < r.now ? doc.fillAndStroke(C.orange, C.orange) : i < r.target ? doc.fillAndStroke("#ffffff", C.orange) : doc.fillAndStroke("#e2e8f0", "#e2e8f0");
      }
      one(`${r.now} of ${r.of}, ${r.target === r.now ? "keep it" : `target ${r.target}`}`, M + 396, y + 3, { size: 9, color: C.ink, width: INNER - 396, align: "right" });
      y += 22;
    }
  }

  // ─── page 1 ───
  const total = input.findings.length, main = input.findings.filter(f => f.severity !== "low"), minor = input.findings.filter(f => f.severity === "low");
  const day = new Date(input.date || Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  watermark();
  doc.rect(0, 0, W, 132).fill(C.navy);
  if (brandLogo) { // on white, so a dark logo can be read
    const k = Math.min(180 / brandLogo.width, 32 / brandLogo.height), w = brandLogo.width * k, h = brandLogo.height * k;
    doc.roundedRect(M, 18, w + 16, h + 10, 5).fill("#ffffff"); doc.image(brandLogo, M + 8, 23, { width: w, height: h });
  } else { if (!brand) logo(doc, M, 28, 26); one(by, brand ? M : M + 34, 30, { name: "bold", size: 16, color: "#ffffff", width: INNER - 130 }); }
  one(day, M, 34, { size: 9, color: "#b6c2d6", align: "right" });
  one(["Website and AI report", input.prepared && `Prepared for ${input.prepared}`].filter(Boolean).join("  ·  "), M, 72, { size: 10, color: "#b6c2d6" });
  if (input.when) one(input.when, M, 72, { size: 9, color: "#b6c2d6", align: "right" });
  one(input.site, M, 86, { name: "bold", size: fit(input.site, 21), color: "#ffffff" });
  y = 152;

  const cards = [], advice = input.advice;
  if (input.ai) cards.push([`${input.ai.named} of ${input.ai.asked}`, "AI answers name you", input.ai.named === 0 ? "#b91c1c" : input.ai.named === input.ai.asked ? "#15803d" : "#a16207"]);
  if (input.score != null) cards.push([`${input.score}/100`, input.kind === "free" ? "Homepage health" : "Website health", input.score >= 75 ? "#15803d" : input.score >= 45 ? "#a16207" : "#b91c1c"]);
  if (total || input.score != null) cards.push([String(total), total === 1 ? "thing to fix" : "things to fix", C.ink]);
  if (advice?.namesake) cards.splice(1, 0, ["Mixed up", "with another website", "#b91c1c"]);
  else if (advice?.by_name) cards.splice(1, 0, [String(advice.wrong_facts.length), advice.wrong_facts.length === 1 ? "fact AI gets wrong" : "facts AI gets wrong", advice.wrong_facts.length ? "#b91c1c" : "#15803d"]);
  const cw = (INNER - 12 * (cards.length - 1)) / Math.max(1, cards.length);
  cards.forEach(([big, small, color], i) => {
    const x = M + i * (cw + 12);
    doc.roundedRect(x, y, cw, 62, 8).lineWidth(0.8).stroke(C.line);
    one(big, x, y + 9, { name: "bold", size: 21, color, width: cw, align: "center" });
    one(small, x, y + 40, { size: 9, color: C.muted, width: cw, align: "center" });
  });
  if (cards.length) y += 80;

  if (input.kind === "free") {
    const text = input.full
      ? "This report covers your homepage only. Your full report comes after your first full audit: up to 50 pages, what AI says about you, your positions and targets, and your tasks for the month." + (brand ? "" : " Open it from your dashboard.")
      : "This is the free report of your homepage. The full report in the 180-Day Pass covers up to 50 pages, what AI says about you, your positions and targets, and your tasks for the month. See a full sample: heyranks.com/sample-report";
    use("", "body", 9.2); const h = doc.heightOfString(text, { width: INNER - 28, lineGap: 2.5 }) + 20;
    doc.roundedRect(M, y, INNER, h, 7).fill("#eef2fb");
    if (!input.full) doc.link(M, y, INNER, h, "https://www.heyranks.com/sample-report");
    doc.fillColor(C.text); doc.text(text, M + 14, y + 10, { width: INNER - 28, lineGap: 2.5 });
    y += h + 16;
  }

  if (input.blocked) { heading("We couldn't read your pages this time"); write(`${input.blocked} This report covers what we could check without them.`, { size: 10, after: 11 }); }
  if (input.summary) { heading("Where you stand"); write(input.summary, { size: 10, after: 11 }); }

  const goals = goalCounts(input.findings);
  const goalList = () => {
    heading(`What your ${plural(total, "fix", "fixes")} will help`);
    const most = Math.max(...goals.map(g => g.count));
    for (const g of goals) {
      need(30);
      one(g.label, M, y, { name: "bold", size: 10, color: C.ink, width: 118 });
      doc.roundedRect(M + 124, y + 3, 76, 8, 2).fill("#e8edf3");
      doc.roundedRect(M + 124, y + 3, Math.max(6, 76 * g.count / most), 8, 2).fill(C.blue);
      one(String(g.count), M + 208, y, { name: "bold", size: 10, color: C.ink, width: 22 });
      one(g.about, M + 232, y + 1, { size: 8, color: C.muted, width: INNER - 232 });
      y += 20;
    }
    y += 8;
  };
  if (goals.length > 1) goalList();

  if (input.ai && !advice) {
    const { named, asked, question, more, rivals } = input.ai, names = [...new Set(rivals.filter(Boolean))].slice(0, 5);
    write(named === 0 ? "AI doesn't mention you yet" : named === asked ? "AI mentions you" : "AI mentions you some of the time", { name: "bold", size: 14, color: C.ink, after: 4 });
    write(`We asked: ${question.replace(/[“”"]/g, "")}${more ? ` We also asked ${plural(more, "more question")}.` : ""}`, { after: 3 });
    if (names.length) write(`${named ? "It also names" : "It names these instead"}: ${names.join(", ")}.`, { after: 3 });
    if (input.kind === "audit") write("We couldn't compare what AI says about you with your website this time, so that page isn't in this report.", { size: 9, color: C.muted, after: 3 });
    y += 9;
  }

  if (input.aiChange) {
    const { since, named, asked, wrong, sent } = input.aiChange;
    heading("What changed in AI's answers");
    write(`On ${dayMonth(since)}, ${named[0]} of ${asked[0]} answers mentioned you. Now it's ${named[1]} of ${asked[1]}.`, { after: 2 });
    if (wrong) write(`AI got ${plural(wrong[0], "fact")} about you wrong then, and ${wrong[1]} now.`, { after: 2 });
    if (sent.length) write(`You marked your message to ${sent.join(", ")} as sent. A website can take weeks to answer, and AI longer to notice.`, { after: 2 });
    y += 8;
  }

  if (input.progress) {
    const { since, change, fixed, added, still } = input.progress;
    heading(`Since your report of ${dayMonth(since)}`);
    if (change !== null) write(change > 0 ? `Your score went up by ${change}.` : change < 0 ? `Your score went down by ${-change}.` : "Your score is the same.", { after: 3 });
    const list = (title, items, color) => {
      write(`${title} (${items.length})`, { name: "bold", size: 9.5, color, after: 1 });
      items.slice(0, MAX_ITEMS).forEach(t => write(`•  ${t}`, { x: M + 6, gap: 1 }));
      if (items.length > MAX_ITEMS) write(`and ${items.length - MAX_ITEMS} more`, { x: M + 6, color: C.muted, gap: 1 });
      y += 4;
    };
    if (fixed.length) list("Fixed", fixed, "#15803d"); else write("Nothing on the list has been fixed yet.", { after: 3 });
    if (still.length) list("Marked as done, but still there", still, "#a16207");
    if (added.length) list("New", added, "#b91c1c");
    y += 6;
  }

  const tasks = input.tasks || [];
  if (tasks.length) {
    heading(`Your ${plural(tasks.length, "task")} this month`);
    tasks.forEach((t, i) => {
      need(44);
      doc.roundedRect(M, y, INNER, 38, 7).lineWidth(0.8).stroke(C.line);
      one(`${i + 1}`, M + 14, y + 9, { name: "bold", size: 14, color: C.blue, width: 20 });
      one(t.title, M + 40, y + 6, { name: "bold", size: 10.5, color: C.ink, width: INNER - 54 });
      one([t.time && `Takes ${t.time}`, WHERE[t.check_id] || "On your website"].filter(Boolean).join("  ·  "), M + 40, y + 21, { size: 8.5, color: C.muted, width: INNER - 54 });
      y += 45;
    });
    write("Each task has its own page with the steps and the text to copy.", { size: 9, color: C.muted });
  }

  if (advice) {
    newPage();
    write("What AI says about you", { name: "bold", size: 18, color: C.ink, after: 3 });
    write(`We asked AI ${advice.by_name ? "about you by name" : "your customers' question"} on ${dayMonth(advice.at)}, with web search on, and compared the answer with your website.`, { size: 9, color: C.muted, after: 10 });
    if (advice.namesake) {
      heading("AI mixes you up with another website");
      write(`We asked about you by name, and the answer described ${advice.namesake}, a website with the same name. A customer who asks AI about you may read about them instead.`, { after: 8 });
    }
    if (advice.wrong_facts.length || (advice.by_name && !advice.namesake)) heading(advice.wrong_facts.length ? "What AI gets wrong" : "We found no wrong facts");
    if (advice.by_name && !advice.namesake && !advice.wrong_facts.length) write("Nothing in its answer contradicted the pages we read on your website.", { after: 8 });
    for (const w of advice.wrong_facts) {
      const half = (INNER - 40) / 2; use("", "body", 9.5);
      const h = Math.max(...[w.ai_said, w.site_says].map(s => doc.heightOfString(clean(`“${s}”`, "body"), { width: half, lineGap: 2 })));
      need(h + 40);
      doc.roundedRect(M, y, INNER, h + 32, 7).lineWidth(0.8).stroke(C.line);
      [["AI said", w.ai_said, "#b91c1c"], ["Your website says", w.site_says, "#15803d"]].forEach(([t, s, color], k) => {
        const x = M + 14 + k * (half + 12);
        one(t, x, y + 8, { name: "bold", size: 8.5, color, width: half });
        use("", "body", 9.5); doc.fillColor(C.text); put(clean(`“${s}”`, "body"), x, y + 22, { width: half, lineGap: 2 }, "body");
      });
      y += h + 40;
    }
    if (advice.by_name && advice.missing_facts.length) {
      heading("What AI couldn't tell your customers");
      advice.missing_facts.forEach(m => write(`•  ${m.fact}${m.why ? `: ${m.why}` : ""}`, { x: M + 6, after: 2 }));
      y += 8;
    }
    if (input.ai) {
      const { named, asked, question, more, assistants } = input.ai;
      heading(named === 0 ? "AI doesn't recommend you yet" : named === asked ? "AI recommends you" : "AI recommends you some of the time");
      write(`${named} of ${plural(asked, "answer")} mentioned you. We asked ${assistants > 1 ? `${assistants} AI assistants` : "an AI assistant"}: “${question.replace(/[“”"]/g, "")}”${more ? ` and ${plural(more, "more question")}` : ""}.`, { after: 8 });
    }
    if (advice.rivals.length) {
      heading("Who AI names instead, and why");
      advice.rivals.forEach((r, i) => {
        need(40);
        write(`${i + 1}.  ${r.name}`, { name: "bold", size: 10, color: C.ink, after: 1 });
        if (r.reason) write(r.reason, { x: M + 16, after: 1 });
        if (r.sources.length) write(`AI read: ${[...new Set(r.sources.map(s => s.host))].join(", ")}`, { x: M + 16, size: 8.5, color: C.muted, after: 1 });
        y += 5;
      });
    }
    write("AI answers change from day to day and from person to person, so read this as a snapshot.", { size: 8.5, color: C.muted });
  }

  // The same page as in the sample report, also when something wasn't measured: it then says why and how to switch it on.
  if (input.kind === "audit") positions(input.ranks || {});

  tasks.forEach((t, i) => {
    newPage();
    write(`Task ${i + 1} of ${tasks.length}  ·  ${WHERE[t.check_id] || "On your website"}${t.time ? `  ·  Takes ${t.time}` : ""}`, { size: 9, color: C.muted, after: 3 });
    write(t.title, { name: "bold", size: 18, color: C.ink, after: 10 });
    const why = t.first || t.data?.why || t.why;
    if (why || t.impact) { heading("Why this matters"); write([why, t.first ? null : t.impact].filter(Boolean).join(" "), { size: 10, after: 9 }); }
    details(t, true);
    // Only when it fits: this line alone must not start a page.
    if (y + 28 < BOTTOM) write(`Not your thing? Send this page to whoever looks after your website. When it's done, ${brand ? `tell ${by}` : "mark it as done in your dashboard"}.`, { size: 9, color: C.muted });
  });

  if (total && tasks.length) newPage();
  if (total) {
    heading(tasks.length ? "Everything we found on your website" : "What to fix, in this order");
    // a little tighter when that keeps the whole list on one page
    const step = Math.max(18, Math.min(22, (BOTTOM - y - 92) / (main.length + minor.length)));
    const row = (f, i) => {
      need(step + 2);
      const top = y;
      one(`${i + 1}`, M, top + 3, { name: "bold", size: 9.5, color: C.blue, width: 18 });
      one(f.title, M + 22, top + 3, { size: 9.5, color: C.ink, width: INNER - 200 });
      one(f.time || "", W - M - 170, top + 3.5, { size: 8.5, color: C.muted, width: 100 });
      chip(f.severity, W - M - 56, top + 3);
      y = top + step;
      doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.5).stroke(C.line);
    };
    [...main, ...minor].forEach(row);
    y += 10;
    if (input.merged) write("Your homepage's two speed problems are one job, so they are one fix here. The online report counts them separately.", { size: 9, color: C.muted, after: 4 });
    if (y + 44 < BOTTOM) write(`Every fix says how strong the proof is. ${PROOF.official.label}: Google, OpenAI or an official standard documents it. ${PROOF.study.label}: a published study found it. ${PROOF.practice.label}: it helps visitors, with no known effect on ranking.`, { size: 9, color: C.muted, after: 4 });
    if (y + 30 < BOTTOM) write(input.findings.some(f => f.locked) ? `The next pages explain each one, with the steps and the code for the first ${FREE_FIXES}. You can send this file to whoever looks after your website.` : "The next pages explain each one, with the steps and the code. You can send this file to whoever looks after your website.", { size: 9, color: C.muted });
  } else if (input.score != null) write("We found nothing to fix in what we could check.", { name: "bold", size: 11, color: C.ink, after: 8 });
  else write("The website blocked our reader, so this report covers only what AI says about you.", { size: 10, after: 8 });

  // ─── one block per fix ───
  /** What we found, the steps, the text or code to copy and how to check it. */
  function details(f, full) {
    const found = f.evidence?.detected || f.evidence?.actual;
    if (found) { label("What we found"); write(found, { after: 3 }); }
    if (ADVICE.has(f.check_id)) (f.items || []).forEach(x => write(`•  ${x.actual}`, { x: M + 6, size: 8.8, gap: 1, after: 1 }));
    const urls = (f.items || []).filter(x => x?.url);
    if (urls.length > 1 || (urls.length && input.kind === "audit")) {
      for (const x of urls.slice(0, MAX_ITEMS)) write(`•  ${x.url}${x.actual ? `  (${String(x.actual).slice(0, 80)})` : ""}`, { x: M + 6, size: 8.4, color: C.muted, gap: 1 });
      if (urls.length > MAX_ITEMS) write(`and ${urls.length - MAX_ITEMS} more`, { x: M + 6, size: 8.4, color: C.muted });
      y += 3;
    }
    const goal = f.evidence?.expected;
    if (goal && !ADVICE.has(f.check_id)) { label("What it should be"); write(goal, { after: 3 }); }
    if ((full || f.locked) && f.why && !(input.tasks || []).includes(f)) { label("Why it matters"); write(f.why, { after: 4 }); }
    if (f.proof && !ADVICE.has(f.check_id)) { label(`Does it help? ${f.proof.label}`); write(f.proof.text, { after: 4 }); }
    if (f.locked) {
      need(18);
      const top = y;
      write("Fix included in the 180-Day Pass", { name: "bold", size: 9.2, color: C.blue, after: 3 });
      doc.link(M, top, 170, y - top, `https://www.heyranks.com/signup?plan=180day&website=${encodeURIComponent(input.site)}`);
    }
    if (f.steps?.length) { label("How to do it"); f.steps.forEach((s, k) => write(`${k + 1}.  ${s}`, { x: M + 6, after: 1.5 })); y += 3; }
    if (f.code) { label(f.code_label || "Code"); code(f.code); }
    if (full && f.verify && !(/^re-?run/i.test(f.verify))) { label("How to check it worked"); write(f.verify, { after: 6 }); }
  }
  if (total) newPage();
  const block = (f, i, full) => {
    need(full ? 130 : 60);
    const top = y, w = chip(f.severity, M, top + 2);
    y = top;
    write(`${i + 1}. ${f.title}`, { x: M + w + 8, name: "bold", size: full ? 12.5 : 10.5, color: C.ink, after: 1 });
    y = Math.max(y, top + 19);
    const meta = [f.goal_label && `Helps: ${f.goal_label}`, f.time && `takes ${f.time}`, f.expertise && `needs: ${f.expertise.toLowerCase().replace(/\bdns\b/g, "DNS").replace(/\bseo\b/g, "SEO")}`].filter(Boolean).join("  ·  ");
    write(meta, { size: 8.3, color: C.muted, after: 5 });
    if (tasks.includes(f)) write(`This is task ${tasks.indexOf(f) + 1}: see its page above.`, { after: 2 }); else details(f, full);
    y += 8;
    if (y < BOTTOM - 20) { doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.6).stroke(C.line); y += 13; }
  };
  [...main, ...minor].forEach((f, i) => block(f, i, f.severity !== "low" && i < DETAILED));

  if (input.ideas?.length) {
    need(180);
    heading("Ideas for stronger answers");
    write("These aren't problems and don't change your score. They make your pages easier to read and to quote.", { size: 9, color: C.muted, after: 6 });
    for (const f of input.ideas) {
      need(130);
      write(f.title, { name: "bold", size: 11.5, color: C.ink, after: 1 });
      write(`Helps: ${f.goal_label}  ·  takes ${f.time}`, { size: 8.3, color: C.muted, after: 5 });
      details(f, true); y += 6;
    }
  }

  need(96); y += 2;
  write("When you've made the changes", { name: "bold", size: 12, color: C.ink, after: 3 });
  write(brand ? `Tell ${by} which fixes are done, so they can be checked on your live website.` : input.kind === "free"
    ? `Run the free check again at heyranks.com to see what changed. It covers your homepage. The 180-Day Pass checks up to 50 pages every Monday and asks AI about you every month, for one payment of ${PRICE_TOKENS.P180_BOTH}.`
    : "Mark each fix as done in your dashboard and we check it on your live website. Your next report comes on Monday.", { after: 4 });
  write("Nobody can guarantee a place in Google or what an AI will recommend. Google says a change can show in a few hours or take several months, so compare your reports month by month.", { size: 8.5, color: C.muted });

  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i);
    one(brand ? by : "heyranks.com", M, H - 34, { size: 8, color: C.muted });
    one(`Page ${i + 1} of ${count}`, M, H - 34, { size: 8, color: C.muted, align: "right" });
  }
  doc.end();
  return finished;
}

/** The email attachment for sendEmail, or null when the report couldn't be made (the email still goes out). */
export async function reportAttachment(input) {
  if (!input) return null;
  try { return { filename: reportFilename(input.site, input.brand), content: (await reportPdf(input)).toString("base64") }; }
  catch (err) { console.error("[report] pdf failed", err); return null; }
}
