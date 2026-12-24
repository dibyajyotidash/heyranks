// /sample-report is report.html itself, which shows assets/sample-report.json when served at that path. The report page
// is private (noindex) and empty until its script runs, so the public sample gets its own title, description and an
// introduction that search engines and AI assistants can read.
const TITLE = "Sample AI visibility report for a dental clinic | HeyRanks";
const DESC = "See a full HeyRanks report for a made-up dental clinic: website score, what AI assistants can read, the most important fixes, and the code to paste.";
const HEAD = `<title>${TITLE}</title>
<meta name="description" content="${DESC}">
<link rel="canonical" href="https://www.heyranks.com/sample-report">
<meta property="og:type" content="website"><meta property="og:url" content="https://www.heyranks.com/sample-report">
<meta property="og:title" content="${TITLE}"><meta property="og:description" content="${DESC}">
<meta property="og:image" content="https://www.heyranks.com/og.png"><meta name="twitter:card" content="summary_large_image">`;
const INTRO = `<div id="state" role="status" aria-live="polite"><div class="card">
    <h1 style="font-size:1.6rem">Sample report: Sunrise Dental</h1>
    <p>Sunrise Dental is a made-up clinic in Bhubaneswar. We ran our real audit on a made-up website, so you can see what a 180-Day Pass report contains:</p>
    <ul><li>A score out of 100 for the website, and for each area such as search basics, content, speed and security</li>
    <li>The most important problems first, each with the evidence, a step-by-step fix and code to paste</li>
    <li>Whether AI assistants can read the business's name, address, services and opening hours</li>
    <li>Every page we crawled, and how the score changes from week to week</li></ul>
    <p><a href="/#scan">Check your own website free</a> or <a href="/pricing">see pricing</a>.</p></div></div>`;

export function samplePage(html) {
  const swaps = [
    [/<title>[^<]*<\/title>\s*<meta name="robots" content="noindex">/, HEAD],
    ['<div id="state" role="status" aria-live="polite"></div>', INTRO],
  ];
  return swaps.reduce((s, [from, to]) => {
    const out = s.replace(from, () => to);
    if (out === s) throw new Error(`report.html changed: sample-page.mjs can't find ${from}`);
    return out;
  }, html);
}
