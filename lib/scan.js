/**
 * The homepage scan (free scan, rescans, weekly reports) and the site-level evidence the full audit
 * reuses. Collects everything in parallel, then scores it with lib/analysis.js.
 */
import { fetchPublic, isPrivateAddress, checkHost, isIpLiteral } from "./net.js";
import { analyzeEmail, organizationalDomain, domainRegistration, dnssecSigned, tlsCertificate } from "./domain.js";
import { analyticsIn, parseRobots, parseSitemap, fetchPageRecord, normalizeUrl, sameSite, robotsAllows } from "./crawler.js";
import { pageSpeed } from "./providers.js";
import { runChecks, scoreChecks, toFindings, legacyIssues, passedLabels, improvementPath, SCORE_VERSION, AI_BOTS, AI_TRAINING_BOTS } from "./analysis.js";
import { presentFinding } from "./catalog.js";
import { gatherFootprint } from "./footprint.js";

/** One DNS label: letters, digits and hyphens, 1-63 characters, not starting or ending with a hyphen. */
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** Top-level domain: letters (com, in, co.uk's uk) or an international one in punycode (xn--...). */
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const NOT_A_SITE = "That doesn't look like a website address.";

/**
 * Validates a user-typed website and returns its URL (only the hostname is used). Accepts what people paste:
 * "example.com", "https://www.Example.com/page?x=1", "bücher.de" (converted to punycode), a trailing dot.
 * Rejects other schemes (ftp://), malformed names ("..", "-.com", "a..b", labels over 63 characters,
 * names over 253) and private or internal addresses. Throws a message the visitor can act on.
 */
export function normalize(input) {
  const raw = String(input || "").trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) throw new Error("Please enter a website address (http or https).");
  const u = raw.replace(/^https?:\/\//i, "").replace(/^\/\//, "");
  if (!u) throw new Error("Please enter a website.");
  if (!u.includes(".")) throw new Error(NOT_A_SITE);
  let url;
  try { url = new URL("https://" + u); } catch { throw new Error(NOT_A_SITE); }
  url.hostname = url.hostname.replace(/\.$/, ""); // "example.com." is the same site as "example.com"
  const host = url.hostname;
  if (isPrivateAddress(host)) throw new Error("That address points to a private network, which we don't scan.");
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) { // a public IPv4 address is allowed as is; names must be valid DNS names
    const labels = host.split(".");
    if (host.length > 253 || labels.length < 2 || !labels.every(l => LABEL.test(l)) || !TLD.test(labels.at(-1))) throw new Error(NOT_A_SITE);
  }
  return url;
}

const MAX_SITEMAP_URLS = 500;
/** An answer that settles whether a file exists: 2xx, or a 4xx other than 429. 5xx, 429 and no answer don't. */
const definite = s => (s >= 200 && s < 300) || (s >= 400 && s < 500 && s !== 429);
const DISALLOW_ALL = { groups: [{ agents: ["*"], rules: [{ allow: false, path: "/" }], crawlDelay: null }], sitemaps: [] };

const secs = ms => Math.max(1, Math.round(ms / 1000));
const waitText = ms => ms >= 90_000 ? `about ${Math.round(ms / 60_000)} minutes` : `${secs(ms)} seconds`;

/** A specific, customer-facing reason the homepage couldn't be read: what happened, and what to do about it. */
export function unreachableMessage(host, home) {
  const s = home.status;
  // A firewall's browser check: only people can pass it, so trying again later gives the same answer.
  if (home.challenge === "vercel") return `${host} is behind Vercel's firewall, which showed our crawler an "are you human?" check (HTTP ${s}) instead of your page. Trying again won't change that. You don't need to turn your protection off to let HeyRanks in. In your Vercel project, open Firewall, then ⋯, Configure, and add a rule: if User Agent contains "HeyRanksBot", then Bypass. Save and publish it, then start again. Still blocked? Attack Mode may be on: it ends by itself within 24 hours, so try again after that. Some AI assistants and search tools can be turned away by the same check.`;
  if (home.challenge === "cloudflare") return `${host} is behind Cloudflare, which showed our crawler an "are you human?" check (HTTP ${s}) instead of your page. Trying again won't change that. To let HeyRanks in: in Cloudflare, open Security, then WAF, and add a custom rule that skips the check for the user agent "HeyRanksBot". Then start again. Some AI assistants and search tools can be turned away by the same check.`;
  if (s === 401 || s === 403) return `${host} refused our crawler (HTTP ${s}). If you use a firewall or bot protection (for example Cloudflare), allow the user agent "HeyRanksBot" and try again.`;
  if (s === 429) {
    const waited = home.waited_ms ? `, and was still busy after we waited ${secs(home.waited_ms)} seconds and asked again` : "";
    const when = home.retry_after_ms > 60_000 ? `It asked us to come back in ${waitText(home.retry_after_ms)}, so please try again after that.` : "Please try again in 10–15 minutes.";
    return `${host} asked us to slow down (HTTP 429)${waited}. ${when} If it keeps happening, a firewall or rate limit at your hosting is turning crawlers away: allow the user agent "HeyRanksBot" there.`;
  }
  if (s === 404 || s === 410) return `${host}'s homepage returned HTTP ${s} (not found).`;
  if (s >= 500) return `${host} returned a server error (HTTP ${s}). Check the site is up and try again.`;
  if (s >= 400) return `${host}'s homepage returned HTTP ${s}.`;
  const why = home.httpsError && home.httpsError !== home.error ? home.httpsError : home.error;
  if (why === "dns") return `${host} doesn't resolve in DNS. Check the address is spelled correctly.`;
  if (why === "private") return "That address points to a private network, which we don't scan.";
  if (why === "timeout") return `${host} didn't respond within 10 seconds. Check the site is online and try again.`;
  if (why === "refused") return `${host} refused the connection. Check the site is online and try again.`;
  return `We couldn't open ${host}. Check the site is online and try again.`;
}

/** Finds and reads the sitemap: robots.txt Sitemap: lines, then /sitemap.xml and /sitemap_index.xml. */
export async function discoverSitemap(origin, host, robotsParsed) {
  const candidates = [...new Set([...(robotsParsed?.sitemaps || []).map(s => normalizeUrl(s, origin)).filter(u => u && sameSite(u, host)).slice(0, 3),
    `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`])];
  const out = { measured: false, found: false, valid: false, files: [], urls: [] }, dates = [];
  for (const url of candidates) {
    const r = await fetchPublic(url, 8000);
    if (definite(r.status)) out.measured = true; // a 2xx or a real "not there" means we could check; 5xx, 429 and timeouts don't
    if (!r.ok) continue;
    out.found = true;
    const sm = parseSitemap(r.text);
    if (!sm.type) continue;
    out.valid = true;
    out.files.push(url);
    if (sm.type === "urlset") { out.urls.push(...sm.urls.map(u => u.loc)); dates.push(...sm.urls.map(u => u.lastmod)); }
    else {
      for (const child of sm.sitemaps.filter(s => sameSite(s, host)).slice(0, 4)) {
        const c = await fetchPublic(child, 8000);
        const cs = c.ok ? parseSitemap(c.text) : null;
        if (cs?.type === "urlset") { out.files.push(child); out.urls.push(...cs.urls.map(u => u.loc)); dates.push(...cs.urls.map(u => u.lastmod)); }
        if (out.urls.length >= MAX_SITEMAP_URLS) break;
      }
    }
    break;
  }
  out.urls = [...new Set(out.urls.map(u => normalizeUrl(u, origin)).filter(u => u && sameSite(u, host)))].slice(0, MAX_SITEMAP_URLS);
  // How many entries say when the page last changed.
  out.lastmod = { total: dates.length, dated: dates.filter(d => Number.isFinite(Date.parse(d))).length };
  return out;
}

/** The same address with or without www, or null for a subdomain such as shop.example.com. */
const otherSpelling = (host, org) => (!org ? null : host === org ? `www.${org}` : host === `www.${org}` ? org : null);
/**
 * Does the other spelling lead to the site? { host, measured, state: "ok" | "both" | "tls" | "dns" | "down" }
 * `home` is the fetched homepage: when the scanned address itself sends visitors to the other one, all is well.
 */
export async function checkVariant(other, host, home) {
  const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };
  const main = hostOf(home.final_url);
  if (!home.status) return null;
  if (main === other) return { host: other, measured: true, state: "ok" };
  let r = await fetchPublic(`https://${other}/`, 8000, { readBody: false });
  const first = r;
  if (!r.status) r = await fetchPublic(`http://${other}/`, 8000, { readBody: false }); // browsers fall back to http:// too
  const out = { host: other, measured: true };
  if (r.status) {
    const landed = hostOf(r.finalUrl);
    if (landed === host || landed === main) return { ...out, state: first.error === "tls" ? "tls" : "ok", http_works: !first.status };
    if (r.status >= 200 && r.status < 300 && landed === other) return { ...out, state: "both" };
    if (r.status < 400 && landed !== other) return { ...out, state: "ok" }; // both go on to a third address
    return { ...out, measured: false };
  }
  if (first.error === "tls") return { ...out, state: "tls" };
  if (first.error === "dns") return { ...out, state: "dns" };
  return first.error === "refused" && r.error === "refused" ? { ...out, state: "down" } : { ...out, measured: false }; // a timeout may be our side
}
/** How the site answers for a page that can't exist. Google calls a "200 OK" here a soft 404. */
export async function checkMissingPage(origin) {
  const path = `/heyranks-test-page-that-does-not-exist-${Math.random().toString(36).slice(2, 8)}`;
  const r = await fetchPublic(`${origin}${path}`, 8000);
  if (r.status === 404 || r.status === 410) return { measured: true, ok: true, status: r.status };
  if (!r.ok) return { measured: false };
  const noindex = /noindex/i.test(r.headers["x-robots-tag"] || "") || /<meta[^>]{0,200}noindex/i.test(r.text.slice(0, 100_000));
  return { measured: true, ok: noindex, noindex, status: r.status, final_url: r.finalUrl, redirected: !r.finalUrl.includes(path) };
}

/**
 * Everything a scan or an audit knows about the site apart from the crawl.
 * opts.psi: false | "mobile" (performance only) | "full" (mobile + desktop, all Lighthouse categories)
 * opts.psiMs: time limit for each PageSpeed run (default 60 s). The free scan uses a short one so visitors
 *   get results fast; a site Google can't test in time shows speed as "not measured".
 * opts.tls: certificate inspector (tests pass a stub).
 * opts.footprint: also gather the free check's "what anyone can find out" data (more pages, the domain owner, the
 *   hosting network) while the speed test runs; returned as data.footprint.
 */
export async function collectSite(hostname, env, opts = {}) {
  const host = hostname.toLowerCase();
  if (isPrivateAddress(host)) return null;
  const hostCheck = await checkHost(host);
  if (!hostCheck.ok) {
    // A name that doesn't exist gets "check the spelling", not "private network".
    if (hostCheck.reason !== "dns") return null;
    const home = { status: 0, error: "dns" };
    return { unreachable: true, home, message: unreachableMessage(host, home) };
  }
  const org = organizationalDomain(host);
  let origin = `https://${host}`;
  const psiMode = opts.psi === undefined ? "mobile" : opts.psi;
  const tlsFn = opts.tls || tlsCertificate;

  // HTTPS first; if it can't connect, read the http:// site instead, remembering why HTTPS failed.
  // If the site says "slow down", wait as it asks and try once more (opts.slowDown; see fetchPageRecord).
  const keepHtml = !!opts.footprint;
  const slowDown = { tries: 1, maxWaitMs: 8000, ...opts.slowDown };
  const homeP = fetchPageRecord(`${origin}/`, { keepHtml, slowDown }).then(async r => {
    if (r.status) return r;
    const plain = await fetchPageRecord(`http://${host}/`, { keepHtml, slowDown });
    return { ...(plain.status ? plain : r), httpsError: r.error };
  });
  // The site's other files are asked for only after its homepage answers, and not at all if it turned us away:
  // a burst of requests at the same moment is what makes strict rate limits say "slow down". Checks that don't
  // load the site's pages (Google's speed test, DNS, the certificate, the domain registry) start straight away.
  const afterHome = (fetchFn, gapMs = 0) => homeP.then(async h => {
    if (h.status >= 400) return null;
    if (gapMs) await new Promise(res => setTimeout(res, gapMs));
    return fetchFn();
  });
  const robotsP = afterHome(() => fetchPublic(`${origin}/robots.txt`, 8000));
  const rdapP = org ? domainRegistration(org) : null;
  const footprintP = opts.footprint ? gatherFootprint({ host, homeP, robotsP, rdapP, ...(opts.dns ? { dns: opts.dns } : {}) }).catch(() => null) : null;
  const other = otherSpelling(host, org);
  const variantP = other ? homeP.then(h => checkVariant(other, host, h)).catch(() => null) : null;
  const missingP = homeP.then(r => (r.status >= 200 && r.status < 400 ? checkMissingPage(r.final_url?.startsWith("http://") ? `http://${host}` : origin) : null)).catch(() => null);
  // Browsers and Google fall back to /favicon.ico when the page doesn't name an icon.
  const iconP = homeP.then(async h => {
    if (!h.page || h.page.icon) return null;
    await new Promise(res => setTimeout(res, 750));
    const r = await fetchPublic(new URL("/favicon.ico", h.final_url).href, 6000, { readBody: false });
    return { measured: definite(r.status), found: r.ok && !/html/i.test(r.headers["content-type"] || "") };
  }).catch(() => null);
  // Test the address visitors end up on (example.com -> www.example.com), so nobody is told to remove a redirect that
  // is only there because of the address we were given.
  const speedTest = (strategy, categories) => homeP.then(h => pageSpeed(h.status && h.status < 400 && sameSite(h.final_url, host) ? h.final_url : `${origin}/`,
    strategy, env, { categories, ...(opts.psiMs ? { ms: opts.psiMs } : {}) }));
  const allCategories = ["PERFORMANCE", "ACCESSIBILITY", "BEST_PRACTICES", "SEO"];
  // Many sites start their analytics from a script file of their own: read those files when the page itself names no tool.
  const analyticsP = homeP.then(async h => {
    if (!h.page || h.page.analytics.length) return [];
    const files = await Promise.all((h.page.script_files || []).map(u => fetchPublic(u, 5000)));
    return analyticsIn(files.filter(f => f.ok).map(f => f.text).join("\n"));
  }).catch(() => []);
  const restP = Promise.all([
    robotsP,
    afterHome(() => fetchPublic(`${origin}/llms.txt`, 8000), 250),
    afterHome(() => fetchPublic(`http://${host}/`, 8000, { readBody: false }), 500),
    org ? analyzeEmail(host, opts.dns ? { dns: opts.dns } : {}) : null,
    rdapP,
    isIpLiteral(host) ? null : tlsFn(host),
    psiMode ? speedTest("mobile", psiMode === "full" ? allCategories : ["PERFORMANCE"]) : null,
    psiMode === "full" ? speedTest("desktop", allCategories) : null,
  ]);
  // If the homepage answers with an error (e.g. 403 from bot protection), say so now instead of waiting for the
  // speed test, DNS and certificate checks, which can take 20-60 s and wouldn't change the answer.
  let home = await homeP;
  if (home.html !== undefined) { const { html: _html, ...rest } = home; home = rest; } // only the footprint reads the raw page
  if (home.status >= 400) {
    if (opts.allowBlocked && turnedAway(home)) return blockedSite({ host, org, origin, home, rest: await restP, dns: opts.dns });
    restP.catch(() => {}); // the other checks finish (or fail) unobserved
    return { unreachable: true, home, message: unreachableMessage(host, home) };
  }
  let [robotsRes, llmsRes, httpRes, email, rdap, tls, psiMobile, psiDesktop] = await restP;
  // A certificate browsers reject is a finding (critical), not "we couldn't open the site".
  const tlsBlocked = !home.status && home.httpsError === "tls";
  if (!tlsBlocked && (!home.status || home.status >= 400)) return { unreachable: true, home, message: unreachableMessage(host, home) };
  if (home.final_url?.startsWith("http://")) {
    origin = `http://${host}`;
    [robotsRes, llmsRes] = await Promise.all([fetchPublic(`${origin}/robots.txt`, 8000), fetchPublic(`${origin}/llms.txt`, 8000)]);
  }

  // robots.txt: 2xx = rules; other 4xx = no rules (allow all); 5xx = Google treats it as "don't crawl", and so do we;
  // 429 / no answer = not measured.
  const robotsFound = robotsRes.ok && !/<html/i.test(robotsRes.text.slice(0, 500));
  const robotsServerError = robotsRes.status >= 500;
  const robotsParsed = robotsFound ? parseRobots(robotsRes.text) : null;
  const robots = { measured: definite(robotsRes.status) || robotsServerError, found: robotsFound, serverError: robotsServerError, status: robotsRes.status,
    parsed: robotsParsed, crawlRules: robotsServerError ? DISALLOW_ALL : robotsParsed, text: robotsFound ? robotsRes.text.slice(0, 4000) : null };
  const sitemap = await discoverSitemap(origin, host, robots.parsed);
  const dnssec = org ? await dnssecSigned(org, rdap, opts.dns ? { dns: opts.dns } : {}) : null;
  // http:// -> https://: judged by where the first redirect points, so a slow HTTPS hop afterwards doesn't count against it.
  const hops = [...httpRes.chain.map(c => c.url), httpRes.finalUrl];
  const firstRedirect = httpRes.chain[0]?.status >= 300 && httpRes.chain[0]?.status < 400;
  const toHttps = firstRedirect && hops.slice(1).some(u => u?.startsWith("https://") && sameSite(u, host));
  const finalHttp = httpRes.chain.at(-1)?.url || null;
  const footprint = footprintP ? await footprintP : null;
  if (home.page && !home.page.analytics.length) home.page.analytics = [...new Set([...(await analyticsP), ...(psiMobile?.result?.analytics || [])])];

  return {
    host, org, origin,
    home: { ...home, isHome: true },
    pages: [{ ...home, isHome: true, depth: 0 }],
    robots, sitemap,
    llms: { measured: definite(llmsRes.status), found: llmsRes.ok && llmsRes.text.trim().length > 20 && !/<html/i.test(llmsRes.text.slice(0, 500)) },
    httpRedirect: { measured: httpRes.chain.length > 0, toHttps: !!toHttps, final: toHttps ? hops.find((u, i) => i > 0 && u?.startsWith("https://")) : finalHttp, chain: httpRes.chain },
    email, rdap, dnssec, tls,
    hostVariant: await variantP, missingPage: await missingP, favicon: await iconP,
    psi: { mobile: psiMobile?.result || null, desktop: psiDesktop?.result || null, error: psiMobile?.error || null, detail: psiMobile?.detail || null },
    ...(footprint ? { footprint } : {}),
  };
}

/** The site is up but turned our crawler away (firewall, login or rate limit). */
const turnedAway = home => !!home.challenge || [401, 403, 429].includes(home.status);

/**
 * What can be measured about a site that turned our crawler away: its DNS, email records, certificate, domain and
 * Google's speed test. Nothing is taken from the firewall's own page, and everything about the pages is "not measured".
 */
async function blockedSite({ host, org, origin, home, rest: [, , , email, rdap, tls, mobile, desktop], dns }) {
  const record = { ...home, page: null, headers: {}, final_url: `${origin}/`, isHome: true };
  return {
    host, org, origin, blocked: unreachableMessage(host, home), home: record, pages: [{ ...record, depth: 0 }],
    robots: { measured: false, found: false, parsed: null, crawlRules: null, text: null },
    sitemap: { measured: false, found: false, valid: false, files: [], urls: [] }, llms: { measured: false, found: false },
    httpRedirect: { measured: false, toHttps: false, final: null, chain: [] },
    email, rdap, tls, dnssec: org ? await dnssecSigned(org, rdap, dns ? { dns } : {}) : null,
    hostVariant: null, missingPage: null, favicon: null,
    psi: { mobile: mobile?.result || null, desktop: desktop?.result || null, error: mobile?.error || null, detail: mobile?.detail || null },
  };
}

const AI_BOT_AGENTS = [...AI_BOTS, ...AI_TRAINING_BOTS];

/**
 * AI crawler access summary derived from robots.txt rules and the sitemap.
 * Returns which bots are blocked, and how many sitemap URLs each bot can read — no live requests needed.
 */
function buildAiCrawlerStats(data) {
  const rb = data.robots;
  if (!rb?.measured || !rb.parsed) return null;
  const bots = AI_BOT_AGENTS.map(agent => ({
    agent,
    allowed_root: robotsAllows(rb.parsed, agent, "/"),
  }));
  const sitemapUrls = data.sitemap?.urls || [];
  if (sitemapUrls.length) {
    for (const b of bots) {
      b.sitemap_accessible = sitemapUrls.filter(u => {
        try { return robotsAllows(rb.parsed, b.agent, new URL(u).pathname + new URL(u).search); }
        catch { return b.allowed_root; }
      }).length;
      b.sitemap_total = sitemapUrls.length;
    }
  }
  return { bots, checked_at: new Date().toISOString() };
}

/** Compact, display-ready record of a scan for the scans.details column and the dashboard. */
export function scanDetails(data, scores, findings) {
  const e = data.email;
  return {
    score_version: SCORE_VERSION,
    scores: { overall: scores.overall, coverage: scores.coverage, confidence: scores.confidence, capped: scores.capped, counts: scores.counts,
      categories: Object.fromEntries(Object.values(scores.categories).map(c => [c.id, { label: c.label, score: c.score, coverage: c.coverage }])) },
    alerts: scores.alerts,
    findings: findings.map(f => ({ ...f, items: (f.items || []).slice(0, 10) })),
    email: e ? {
      domain: e.domain, host: e.host, spf: e.spf.records, spf_lookups: e.spf.lookups, dmarc: e.dmarc.records[0] || null, dmarc_domain: e.dmarc.domain,
      mx: e.mx.records.slice(0, 5).map(m => m.host), provider: e.provider?.name || null, dkim_selectors: e.dkim.selectors_found, senders: e.senders,
    } : null,
    security: { headers: Object.fromEntries(["strict-transport-security", "x-frame-options", "x-content-type-options", "content-security-policy", "referrer-policy", "permissions-policy"].map(h => [h, data.home.headers?.[h] ?? null])),
      tls: data.tls ? { valid_to: data.tls.valid_to, days_left: data.tls.days_left, issuer: data.tls.issuer, authorized: data.tls.authorized } : null, dnssec: data.dnssec?.signed ?? null },
    domain: data.rdap ? { registrar: data.rdap.registrar, created: data.rdap.created, expires: data.rdap.expires, days_left: data.rdap.days_left, age_years: data.rdap.age_years, nameservers: data.rdap.nameservers, status: data.rdap.status } : null,
    performance: data.psi?.mobile ? { mobile: { scores: data.psi.mobile.scores, lab: data.psi.mobile.lab, field: data.psi.mobile.field } } : null,
    aiCrawler: buildAiCrawlerStats(data),
    schemaFacts: (() => { const f = data.home.page?.jsonld?.facts; return f && Object.keys(f).length ? f : null; })(),
  };
}

// The four homepage areas a visitor can tick for the free check. Every finding belongs to exactly one, so ticking all
// four is the same as ticking none: "technical" is everything the other three don't name.
const SCHEMA_IDS = new Set(["schema", "schema_identity", "schema_contact", "schema_errors", "rating_unsupported", "product_schema", "profiles_linked", "facts_match", "site_name", "faq",
  "contact_info", "location_named", "location_shown", "opening_hours"]);
const CRAWLER_IDS = new Set(["bing_copilot", "script_links", "ai", "llms", "ai_snippets", "robots_blocked", "robots_missing", "readable_without_js"]);
export const FOCUS_AREAS = ["schema", "crawler", "speed", "technical"];
export const focusArea = issue => SCHEMA_IDS.has(issue.id) || issue.category === "local" ? "schema"
  : CRAWLER_IDS.has(issue.id) ? "crawler" : issue.category === "performance" ? "speed" : "technical";

/** Share of the points earned (0-100) in each area the comparison table shows; null when nothing could be measured. */
export function areaScores(checks) {
  const sum = {};
  for (const c of checks) {
    if (!(c.weight > 0) || c.status === "na") continue;
    const area = focusArea({ id: c.id, category: c.category });
    if (area === "technical" && c.category !== "technical" && c.category !== "onpage") continue; // email, security and so on aren't SEO basics
    const s = sum[area] ||= { got: 0, of: 0 };
    s.got += c.weight * c.credit; s.of += c.weight;
  }
  return Object.fromEntries(FOCUS_AREAS.map(a => [a, sum[a] ? Math.round((sum[a].got / sum[a].of) * 100) : null]));
}
/** What the comparison table needs to know about one website, yours or a competitor's. */
export const compareFacts = scan => ({
  areas: areaScores(scan.checks), readiness: scan.scores.categories.ai?.score ?? null, score: scan.score,
  passed: scan.checks.filter(c => c.status === "pass" && c.weight > 0).map(c => c.id),
  failed: scan.checks.filter(c => c.status === "fail" && c.weight > 0).map(c => c.id),
});

/**
 * Homepage scan. opts.focus (some of FOCUS_AREAS) picks which areas the first fixes come from; the score always covers
 * the whole homepage. Returns { unreachable: true, message } when the site can't be opened; otherwise (shape kept for period reports and emails):
 * { score, speed, passed, issues, top_issues, more_issues, details } plus checks / scores / findings / home.
 */
export async function runScan(hostname, env, opts = {}) {
  const data = await collectSite(hostname, env, opts);
  if (!data) return { unreachable: true, message: unreachableMessage(hostname, { status: 0, error: "private" }) };
  if (data.unreachable) return { unreachable: true, message: data.message, status: data.home?.status || 0 };
  const checks = runChecks(data, "scan");
  const scores = scoreChecks(checks);
  const findings = toFindings(checks);
  const issues = legacyIssues(findings);
  const top = (opts.focus?.length ? issues.filter(i => opts.focus.includes(focusArea(i))) : issues).slice(0, 3);
  // What the same scoring gives once the issues shown first are fixed.
  const first = new Set(top.map(i => i.id));
  const scoreAfterTop = scoreChecks(checks.map(c => (first.has(c.finding_id || c.id) ? { ...c, status: "pass", credit: 1 } : c))).overall;
  return {
    score: scores.overall,
    speed: data.psi.mobile?.scores.performance ?? null,
    passed: passedLabels(checks),
    issues,
    top_issues: top,
    score_after_top: scoreAfterTop,
    more_issues: issues.length - top.length,
    details: { ...scanDetails(data, scores, findings), path: improvementPath(checks) },
    checks, scores, findings, home: data.home, sitemapUrls: data.sitemap.urls.length, data,
  };
}

/** Copy-paste fix for an issue: the catalogue's code for that check, using the stored finding when there is one. */
export function codeSnippet(issue, host, finding = null) {
  const f = finding || { check_id: issue.id, data: null, items: null, evidence: null };
  return presentFinding(f, { host, org: organizationalDomain(host) || host, origin: `https://${host}` }).code;
}
