// /sample-report is report.html itself, which shows assets/sample-report.json when served at that path. The report page
// is private (noindex) and empty until its script runs, so the public sample gets its own title and description, and the
// report's main contents as plain HTML for search engines and AI assistants that don't run scripts. The page's script
// replaces them with the interactive report, which shows the same data.
const TITLE = "Sample AI visibility report for a dental clinic | HeyRanks";
const DESC = "See a full HeyRanks report for a made-up dental clinic: website score, what AI assistants can read, the most important fixes, and the code to paste.";
const HEAD = `<title>${TITLE}</title>
<meta name="description" content="${DESC}">
<link rel="canonical" href="https://www.heyranks.com/sample-report">
<meta property="og:type" content="website"><meta property="og:url" content="https://www.heyranks.com/sample-report">
<meta property="og:title" content="${TITLE}"><meta property="og:description" content="${DESC}">
<meta property="og:image" content="https://www.heyranks.com/og.png"><meta name="twitter:card" content="summary_large_image">`;

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const SEVERITY = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const issue = f => `<article><h3>${esc(f.title)}</h3>
      <p><b>${SEVERITY[f.severity]} · ${esc(f.category_label)}.</b> ${esc(f.evidence?.detected)}</p>
      ${f.why ? `<p>${esc(f.why)}</p>` : ""}
      ${f.steps?.length ? `<ol>${f.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}</article>`;

function intro(r) {
  const rank = Object.keys(SEVERITY);
  const issues = r.findings.filter(f => SEVERITY[f.severity]).sort((a, b) => rank.indexOf(a.severity) - rank.indexOf(b.severity));
  const ideas = r.findings.filter(f => f.opportunity).length;
  const scores = r.category_meta.map(c => r.categories[c.id]).filter(c => c && c.score !== null && c.score !== undefined);
  return `<div id="state" role="status" aria-live="polite"><div class="card">
    <h1 style="font-size:1.6rem">Sample report: Sunrise Dental</h1>
    <p>Sunrise Dental is a made-up clinic in Bhubaneswar, and its website, Google positions and AI answers here are made up too. The checks, scores and fixes come from our real audit, so you can see what a 180-Day Pass report contains.</p>
    <p><a href="/#scan">Check your own website free</a> or <a href="/pricing">see pricing</a>.</p>
    <h2>Executive summary</h2>
    <p>${esc(r.summary.executive_summary)}</p>
    <h2>Website health: ${r.audit.score} out of 100</h2>
    <ul>${scores.map(c => `<li>${esc(c.label)}: ${c.score} out of 100</li>`).join("")}</ul>
    <h2>Issues found, most important first</h2>
    <p>We found ${r.findings.length} things: ${count(issues.length, "issue", "issues")} to fix, listed here, ${count(ideas, "opportunity", "opportunities")} and ${count(r.findings.length - issues.length - ideas, "info note", "info notes")}.</p>
    ${issues.map(issue).join("\n    ")}</div></div>`;
}

/** `report` is the parsed assets/sample-report.json. */
export function samplePage(html, report) {
  const swaps = [
    [/<title>[^<]*<\/title>\s*<meta name="robots" content="noindex">/, HEAD],
    ['<div id="state" role="status" aria-live="polite"></div>', intro(report)],
  ];
  return swaps.reduce((s, [from, to]) => {
    const out = s.replace(from, () => to);
    if (out === s) throw new Error(`report.html changed: sample-page.mjs can't find ${from}`);
    return out;
  }, html);
}
