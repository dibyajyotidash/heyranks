/**
 * The final report: one short PDF an owner can read and a web developer can work from. Page 1 says where the site
 * stands and lists the fixes in order; after that, one block per fix with what's wrong, the steps and the code.
 * Used for the free check (email attachment and download) and for full audits (report page and Monday email).
 */
import PDFDocument from "pdfkit";
import { fileURLToPath } from "node:url";
import { presentFinding, SEVERITY_RANK } from "./catalog.js";
import { diffFindings } from "./analysis.js";
import { organizationalDomain } from "./domain.js";
import { PRICE_TOKENS } from "./plans.js";

const font = name => fileURLToPath(new URL(`./report-fonts/${name}`, import.meta.url));
const FONTS = { body: font("NotoSans-Regular.ttf"), bold: font("NotoSans-Bold.ttf"), mono: font("NotoSansMono-Regular.ttf"), hindi: font("NotoSansDevanagari-Regular.ttf") };
const C = { ink: "#0f1720", text: "#334155", muted: "#64748b", line: "#dbe2ea", blue: "#3046d9", orange: "#c2410c", navy: "#0f172e", code: "#eef2f7" };
const SEV = { critical: ["Critical", "#b91c1c"], high: ["High", "#c2410c"], medium: ["Medium", "#a16207"], low: ["Low", "#475569"] };
const W = 595.28, H = 841.89, M = 48, INNER = W - 2 * M, BOTTOM = H - 58;
const DETAILED = 15, MAX_ITEMS = 6, MAX_CODE_LINES = 80;

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ─── what goes in ─────────────────────────────────────────────────────────────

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

/** The report of a free check, from its free_scans row. */
export function freeReportInput(row) {
  const ai = parse(row.ai, null), saved = parse(row.report, []);
  const others = (ai?.providers || []).filter(p => !p.error);
  const samples = ai?.samples || 1, hits = ai ? ai.mentioned_in ?? (ai.mentioned ? 1 : 0) : 0;
  return {
    kind: "free", site: row.hostname, date: row.created_at, score: row.score, scope: "homepage",
    ai: ai?.question ? {
      asked: samples + others.length, named: hits + others.filter(p => p.mentioned).length, question: ai.question,
      rivals: [...(ai.recommendations || []), ...(ai.web_names || [])].filter(x => !x.is_you).map(x => x.name),
    } : null,
    findings: present(saved, row.hostname),
  };
}

/**
 * The report of a finished full audit, or null. Fixes marked ignored, or marked done since this audit started, are
 * left out; one marked done earlier that this audit still found stays in. `since`: when the owner last got a report,
 * so the progress compares with what that one said (default: the audit before this one).
 */
export async function auditReportInput(db, auditId, { since = null } = {}) {
  const a = await db.prepare(`SELECT a.id, a.site_id, a.score, a.created_at, a.finished_at, a.modules, a.summary, s.hostname,
    CASE WHEN json_valid(a.state) THEN json_extract(a.state, '$.collected.origin') END AS origin
    FROM audits a JOIN sites s ON s.id = a.site_id WHERE a.id = ? AND a.status = 'complete'`).bind(auditId).first();
  if (!a) return null;
  const [{ results: rows }, { results: marks }] = await Promise.all([
    db.prepare("SELECT * FROM findings WHERE audit_id = ?").bind(a.id).all(),
    db.prepare("SELECT fingerprint, status, updated_at, verified_at FROM finding_status WHERE site_id = ? AND status IN ('done', 'ignored')").bind(a.site_id).all(),
  ]);
  const before = m => m.status === "done" && m.updated_at < a.created_at && !(m.verified_at >= a.created_at);
  const closed = new Set(marks.filter(m => !before(m)).map(m => m.fingerprint)), claimed = new Set(marks.filter(before).map(m => m.fingerprint));
  const summary = parse(a.summary, {});
  const findings = rows.filter(r => SEV[r.severity] && !closed.has(r.fingerprint))
    .map(r => ({ ...parse(r.data, {}), check_id: r.check_id, category: r.category, severity: r.severity, title: r.title, subject: r.subject }));
  const progress = await auditProgress(db, a, summary, rows, closed, claimed, since);
  return auditInput({ progress, site: a.hostname, date: a.finished_at, score: a.score, origin: a.origin, findings,
    pages: summary.pages?.crawled, vis: parse(a.modules, {}).ai_visibility });
}

/** What changed since the report before this one: { since, score, change, fixed, added, still }, or null when there's none. */
async function auditProgress(db, a, summary, rows, closed, claimed, since) {
  const earlier = "SELECT id, score, summary, finished_at FROM audits WHERE site_id = ? AND status = 'complete' AND finished_at < ?";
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

/** The same, from data already loaded (also used for the public sample). */
export function auditInput({ site, date, score, origin, findings, pages, vis, progress = null }) {
  const asked = vis?.status === "ok" ? (vis.data?.questions || []).filter(q => !q.brand_question && q.answered) : [];
  return {
    kind: "audit", site, date, score, progress, scope: pages ? plural(pages, "page") : "website",
    ai: asked.length ? {
      asked: asked.reduce((n, q) => n + q.answered, 0), named: asked.reduce((n, q) => n + q.mentions, 0),
      question: asked[0].question, more: asked.length - 1, rivals: (vis.data.alternatives || []).map(x => x.name),
    } : null,
    findings: present(findings.sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] || (y.weight || 0) - (x.weight || 0)), site, origin),
  };
}

export const reportFilename = site => `heyranks-report-${String(site).replace(/^www\./, "").replace(/[^a-z0-9.-]/gi, "-")}.pdf`;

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

/** The report as a PDF (Buffer). */
export function reportPdf(input) {
  const doc = new PDFDocument({ size: "A4", margin: 0, font: FONTS.body, bufferPages: true, lang: "en",
    info: { Title: `Website and AI report for ${input.site}`, Author: "HeyRanks", Creator: "HeyRanks" } });
  const chunks = [], finished = new Promise((ok, fail) => doc.on("data", c => chunks.push(c)).on("end", () => ok(Buffer.concat(chunks))).on("error", fail));
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
  let y = 0;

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
    doc.save().opacity(0.04); logo(doc, W / 2 - 168, H / 2 - 190, 380, C.blue); doc.restore();
  };
  function newPage() {
    doc.addPage(); watermark();
    logo(doc, M, 24, 15);
    one("HeyRanks", M + 19, 24, { name: "bold", size: 10, color: C.ink });
    one(input.site, M, 25, { size: 8.5, color: C.muted, align: "right" });
    doc.moveTo(M, 46).lineTo(W - M, 46).lineWidth(0.6).stroke(C.line);
    y = 62;
  }
  const need = h => { if (y + h > BOTTOM) newPage(); };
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

  // ─── page 1 ───
  const total = input.findings.length, main = input.findings.filter(f => f.severity !== "low"), minor = input.findings.filter(f => f.severity === "low");
  const day = new Date(input.date || Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  watermark();
  doc.rect(0, 0, W, 132).fill(C.navy);
  logo(doc, M, 28, 26);
  one("HeyRanks", M + 34, 30, { name: "bold", size: 16, color: "#ffffff" });
  one(day, M, 34, { size: 9, color: "#b6c2d6", align: "right" });
  one("Website and AI report", M, 72, { size: 10, color: "#b6c2d6" });
  one(input.site, M, 86, { name: "bold", size: 21, color: "#ffffff" });
  y = 152;

  const cards = [];
  if (input.ai) cards.push([`${input.ai.named} of ${input.ai.asked}`, "AI answers that name you", input.ai.named === 0 ? "#b91c1c" : input.ai.named === input.ai.asked ? "#15803d" : "#a16207"]);
  if (input.score != null) cards.push([`${input.score}/100`, input.kind === "free" ? "Homepage health" : "Website health", input.score >= 75 ? "#15803d" : input.score >= 45 ? "#a16207" : "#b91c1c"]);
  if (total || input.score != null) cards.push([String(total), total === 1 ? "thing to fix" : "things to fix", C.ink]);
  const cw = (INNER - 12 * (cards.length - 1)) / Math.max(1, cards.length);
  cards.forEach(([big, small, color], i) => {
    const x = M + i * (cw + 12);
    doc.roundedRect(x, y, cw, 62, 8).lineWidth(0.8).stroke(C.line);
    one(big, x, y + 9, { name: "bold", size: 21, color, width: cw, align: "center" });
    one(small, x, y + 40, { size: 9, color: C.muted, width: cw, align: "center" });
  });
  if (cards.length) y += 80;

  if (input.ai) {
    const { named, asked, question, more, rivals } = input.ai, names = [...new Set(rivals.filter(Boolean))].slice(0, 5);
    write(named === 0 ? "AI doesn't name you yet" : named === asked ? "AI names you" : "AI names you some of the time", { name: "bold", size: 14, color: C.ink, after: 4 });
    write(`We asked: ${question.replace(/[“”"]/g, "")}${more ? ` We also asked ${plural(more, "more question")}.` : ""}`, { after: 3 });
    if (names.length) write(`${named ? "It also names" : "It names these instead"}: ${names.join(", ")}.`, { after: 3 });
    y += 9;
  }

  if (input.progress) {
    const { since, change, fixed, added, still } = input.progress;
    const day = new Date(since).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    heading(`Since your report of ${day}`);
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

  if (total) {
    heading("What to fix, in this order");
    const row = (f, i) => {
      need(24);
      const top = y;
      one(`${i + 1}`, M, top + 3, { name: "bold", size: 9.5, color: C.blue, width: 18 });
      one(f.title, M + 22, top + 3, { size: 9.5, color: C.ink, width: INNER - 200 });
      one(f.time || "", W - M - 170, top + 3.5, { size: 8.5, color: C.muted, width: 100 });
      chip(f.severity, W - M - 56, top + 3);
      y = top + 22;
      doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.5).stroke(C.line);
    };
    [...main, ...minor].forEach(row);
    y += 10;
    if (y + 30 < BOTTOM) write("The next pages explain each one, with the steps and the code. You can send this file to whoever looks after your website.", { size: 9, color: C.muted });
  } else if (input.score != null) write("We found nothing to fix in what we could check.", { name: "bold", size: 11, color: C.ink, after: 8 });
  else write("The website blocked our reader, so this report covers only what AI says about you.", { size: 10, after: 8 });

  // ─── one block per fix ───
  if (total) newPage();
  const block = (f, i, full) => {
    need(full ? 130 : 60);
    const top = y, w = chip(f.severity, M, top + 2);
    y = top;
    write(`${i + 1}. ${f.title}`, { x: M + w + 8, name: "bold", size: full ? 12.5 : 10.5, color: C.ink, after: 1 });
    y = Math.max(y, top + 19);
    const meta = [f.category_label, f.time && `takes ${f.time}`, f.expertise && `needs: ${f.expertise.toLowerCase().replace(/\bdns\b/g, "DNS").replace(/\bseo\b/g, "SEO")}`].filter(Boolean).join("  ·  ");
    write(meta, { size: 8.3, color: C.muted, after: 5 });
    const found = f.evidence?.detected || f.evidence?.actual;
    if (found) { label("What we found"); write(found, { after: 3 }); }
    const urls = (f.items || []).filter(x => x?.url);
    if (urls.length > 1 || (urls.length && input.kind === "audit")) {
      for (const x of urls.slice(0, MAX_ITEMS)) write(`•  ${x.url}${x.actual ? `  (${String(x.actual).slice(0, 80)})` : ""}`, { x: M + 6, size: 8.4, color: C.muted, gap: 1 });
      if (urls.length > MAX_ITEMS) write(`and ${urls.length - MAX_ITEMS} more`, { x: M + 6, size: 8.4, color: C.muted });
      y += 3;
    }
    if (full && f.why) { label("Why it matters"); write(f.why, { after: 4 }); }
    if (f.steps?.length) { label("How to fix it"); f.steps.forEach((s, k) => write(`${k + 1}.  ${s}`, { x: M + 6, after: 1.5 })); y += 3; }
    if (f.code) { label("Code"); code(f.code); }
    if (full && f.verify && !(/^re-?run/i.test(f.verify))) { label("How to check it worked"); write(f.verify, { after: 2 }); }
    y += 8;
    if (y < BOTTOM - 20) { doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.6).stroke(C.line); y += 13; }
  };
  [...main, ...minor].forEach((f, i) => block(f, i, f.severity !== "low" && i < DETAILED));

  need(96); y += 2;
  write("When you've made the changes", { name: "bold", size: 12, color: C.ink, after: 3 });
  write(input.kind === "free"
    ? `Run the free check again at heyranks.com to see what changed. It covers your homepage. The 180-Day Pass (${PRICE_TOKENS.P180_BOTH}, one payment) checks up to 50 pages every Monday and asks AI about you every month.`
    : "Mark each fix as done in your dashboard and we check it on your live website. Your next report comes on Monday.", { after: 4 });
  write("Nobody can guarantee what an AI will recommend. These fixes help it read and understand your business.", { size: 8.5, color: C.muted });

  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i);
    one("heyranks.com", M, H - 34, { size: 8, color: C.muted });
    one(`Page ${i + 1} of ${count}`, M, H - 34, { size: 8, color: C.muted, align: "right" });
  }
  doc.end();
  return finished;
}

/** The email attachment for sendEmail, or null when the report couldn't be made (the email still goes out). */
export async function reportAttachment(input) {
  if (!input) return null;
  try { return { filename: reportFilename(input.site), content: (await reportPdf(input)).toString("base64") }; }
  catch (err) { console.error("[report] pdf failed", err); return null; }
}
