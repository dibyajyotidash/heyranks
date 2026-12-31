/**
 * Turns collected evidence into check results, findings and scores. Pure: no network, no database.
 *
 * Scoring (score_version 4: adds qualityChecks(). Version 3 added clarityChecks(), counted AI and conversion readiness
 * for more, and stopped scoring llms.txt, which Google says it ignores and no big AI company says it uses), documented on the report's Methodology section:
 *   - Every check is pass / warn / fail / na. "na" (not measured) is left out of the maths entirely.
 *   - Site-level checks earn all or nothing (warn = half). Page-level checks earn points in proportion to
 *     the share of pages that pass, so 1 bad page out of 40 costs little and 40 out of 40 costs everything.
 *   - Category score = earned / possible points of its measured checks. Overall = category scores weighted
 *     by CATEGORIES[].weight, over categories with at least one measured check.
 *   - Any critical problem caps the overall score at 59, so an average can't hide an outage-level issue.
 *   - Each underlying problem belongs to exactly one check in one category (no double penalties).
 *   - Coverage = share of check weight that was actually measured.
 */
import { CHECKS, CATEGORIES, SEVERITY_RANK, SEVERITIES } from "./catalog.js";
import { robotsAllows, similarity, sameSite, isBusinessType, isLocalType, isOnlineType, detectHosting } from "./crawler.js";
import { askedCity } from "./ai.js";

export const SCORE_VERSION = 5;
/**
 * Crawlers that decide whether an assistant can use a site in its answers. The companies' training crawlers are
 * separate: OpenAI and Anthropic both say blocking those doesn't affect search, so it's the owner's choice, not a fault.
 * Sources: developers.openai.com/api/docs/bots, support.claude.com article 8896518, docs.perplexity.ai.
 */
export const AI_BOTS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "Bingbot"];
export const AI_TRAINING_BOTS = ["GPTBot", "ClaudeBot"];
export const BOT_PRODUCT = { "OAI-SearchBot": "ChatGPT search", "Claude-SearchBot": "Claude search", PerplexityBot: "Perplexity", "Google-Extended": "Gemini", Bingbot: "Microsoft Copilot and Bing" };
const botNames = bots => bots.map(b => `${b} (${BOT_PRODUCT[b]})`).join(", ");
const CRITICAL_CAP = 59;
export const UTILITY_PATH = /\/(contact|privacy|terms|legal|cookie|login|log-in|signin|sign-in|register|signup|cart|basket|checkout|thank|404|search|tag|tags|category|author|feed|sitemap|policy|account)(\/|$|[-.?])/i;

// Checks a homepage-only scan doesn't run (they need a crawl). They don't count against its coverage.
const AUDIT_ONLY = new Set(["sitemap_errors", "noindex_pages", "canonical_conflict", "broken_links", "server_errors", "redirect_chains",
  "duplicate_titles", "duplicate_descriptions", "duplicate_content", "orphan_pages", "url_structure", "deep_pages", "broken_external",
  "cannibalization", "stale_content", "article_author", "product_schema", "a11y_score", "kw_striking", "kw_gap", "competitor_gap", "ai_visibility_gap", "ai_facts", "ai_outreach", "gbp_gaps", "google_index"]);

const pct = n => `${Math.round(n * 100)}%`;
const lowerSeverity = s => SEVERITIES[Math.min(SEVERITY_RANK[s] + 1, SEVERITIES.length - 2)];

/**
 * One check result. `findingId` lets a check report under a more specific catalogue entry (spf ->
 * spf_multiple) while still scoring as the parent check, so its category isn't penalised twice.
 */
function result(id, status, x = {}, findingId = null) {
  const def = CHECKS[id];
  const credit = x.credit ?? (status === "pass" ? 1 : status === "warn" ? 0.5 : 0);
  const child = findingId ? CHECKS[findingId] : null;
  return {
    id, category: def.category, weight: def.weight, status, credit: Math.max(0, Math.min(1, credit)),
    severity: x.severity ?? child?.severity ?? def.severity, title: x.title ?? child?.title ?? def.title, subject: x.subject ?? null,
    evidence: x.evidence ?? null, items: x.items ?? null, data: x.data ?? null, finding_id: findingId,
  };
}
const na = (id, why) => result(id, "na", { evidence: { detected: why } });

const TITLE_MAX = 70, DESC_MAX = 160;
/** A missing title/description keeps the catalogue severity; only a length problem is low. */
const lengthSeverity = id => items => items.some(i => i.kind === "missing") ? CHECKS[id].severity : "low";
/** A finding title that says what's actually wrong instead of "missing or badly sized". */
const lengthTitle = titles => items => {
  const kinds = new Set(items.map(i => i.kind));
  return kinds.size === 1 ? titles[[...kinds][0]] : titles.mixed;
};

/** Page-level check. test(page, record) returns null when the page is fine, else { actual, ...extra }. */
function pageCheck(id, records, test, { expected, minPages = 1, severityFor, titleFor, soften = !severityFor } = {}) {
  if (records.length < minPages) return na(id, "Not enough pages to check.");
  const items = [];
  for (const r of records) {
    const bad = test(r.page, r);
    if (bad) items.push({ url: r.final_url || r.url, ...bad });
  }
  if (!items.length) return result(id, "pass", { evidence: { detected: `All ${records.length} page${records.length === 1 ? "" : "s"} pass.`, expected } });
  const share = items.length / records.length;
  const homeAffected = items.some(i => i.home);
  let severity = severityFor ? severityFor(items, share) : CHECKS[id].severity;
  if (soften && share < 0.2 && !homeAffected && SEVERITY_RANK[severity] <= SEVERITY_RANK.medium) severity = lowerSeverity(severity);
  return result(id, share <= 0.2 ? "warn" : "fail", {
    credit: 1 - share, severity, title: titleFor ? titleFor(items) : undefined,
    evidence: { detected: records.length === 1 ? `${records[0].isHome ? "Homepage" : pathOnly(items[0].url)}: ${items[0].actual}.` : items.length === records.length ? `${records.length === 2 ? "Both" : `All ${records.length}`} pages we checked have this problem.` : `${items.length} of the ${records.length} pages we checked ${items.length === 1 ? "has" : "have"} this problem (${pct(share)}).`, expected, actual: items[0].actual },
    items: items.slice(0, 50),
    data: { affected: items.length, checked: records.length },
  });
}

function mergedSpf(records) {
  const terms = new Set(); let all = "~all";
  for (const r of records) for (const t of r.trim().split(/\s+/).slice(1)) {
    if (/^[+\-~?]?all$/i.test(t)) { if (t.toLowerCase() === "-all") all = "-all"; continue; }
    terms.add(t);
  }
  return `v=spf1 ${[...terms].join(" ")} ${all}`.replace(/\s+/g, " ");
}

// ─── checks ───────────────────────────────────────────────────────────────────

function securityChecks(d, out) {
  const home = d.home;
  // HTTPS that fails certificate validation is reported once, as a certificate problem (not "no HTTPS").
  const tlsFailed = home.httpsError === "tls";
  const https = !tlsFailed && home.status > 0 && home.final_url?.startsWith("https://");
  if (tlsFailed) out.push(result("https", "fail", { severity: "critical", title: "HTTPS fails: browsers don't trust the certificate",
    evidence: { detected: `Connecting to https://${d.host}/ failed certificate validation${d.tls?.error ? ` (${d.tls.error})` : ""}.`,
      expected: "A valid certificate from a trusted authority, covering this host", source: "tls",
      actual: d.tls ? `Issuer: ${d.tls.issuer || "unknown"}; subject: ${d.tls.subject || "unknown"}; valid until ${d.tls.valid_to?.slice(0, 10) || "unknown"}` : "TLS handshake rejected" } }, "tls_cert"));
  else out.push(https ? result("https", "pass", { evidence: { detected: `Homepage served at ${home.final_url}`, source: "crawl" } })
    : result("https", "fail", { evidence: { detected: `The homepage loads at ${home.final_url} (not HTTPS).`, expected: "https://", actual: home.final_url, source: "crawl" } }));

  if (!https && !tlsFailed) out.push(na("http_redirect", "Covered by the HTTPS check."));
  else if (!d.httpRedirect?.measured) out.push(na("http_redirect", "Couldn't request the http:// version."));
  else out.push(d.httpRedirect.toHttps
    ? result("http_redirect", "pass", { evidence: { detected: `http:// redirects to ${d.httpRedirect.final}` } })
    : result("http_redirect", "fail", { evidence: { detected: `http://${d.host}/ ends at ${d.httpRedirect.final || "an error"}.`, expected: "A 301 redirect to https://", actual: (d.httpRedirect.chain || []).map(c => `${c.status} ${c.url}`).join(" → ") } }));

  const t = d.tls;
  if (!https || tlsFailed) out.push(na("tls_cert", "Covered by the HTTPS check."));
  else if (!t) out.push(na("tls_cert", "The certificate couldn't be inspected from our server."));
  else if (!t.authorized) out.push(result("tls_cert", "fail", { severity: "critical", title: "Browsers don't trust the SSL/TLS certificate", evidence: { detected: `Certificate validation failed: ${t.error}`, expected: "A certificate from a trusted authority covering this host", actual: `Issuer: ${t.issuer || "unknown"}, subject: ${t.subject || "unknown"}`, source: "tls" } }));
  else if (t.days_left !== null && t.days_left < 14) out.push(result("tls_cert", "fail", { severity: t.days_left < 7 ? "critical" : "high", title: t.days_left < 0 ? "The SSL/TLS certificate has expired" : `SSL/TLS certificate expires in ${t.days_left} days`, evidence: { detected: `Valid until ${t.valid_to}`, expected: "Renewed automatically at least 2 weeks before expiry", actual: `${t.days_left} days left (issuer ${t.issuer})`, source: "tls" } }));
  else out.push(result("tls_cert", "pass", { evidence: { detected: `Valid until ${t.valid_to?.slice(0, 10)} (${t.days_left} days), issuer ${t.issuer}`, source: "tls" } }));

  const pages = d.pages.filter(r => r.page && (r.final_url || "").startsWith("https://"));
  out.push(pageCheck("mixed_content", pages, (p, r) => (p.mixed.active.length || p.mixed.passive.length)
    ? { actual: `${p.mixed.active.length} blocked, ${p.mixed.passive.length} flagged`, files: [...p.mixed.active, ...p.mixed.passive].slice(0, 5), active: p.mixed.active.length > 0, home: r.isHome } : null,
  { expected: "Every image, script and stylesheet loaded over https://", severityFor: items => (items.some(i => i.active) ? "high" : "medium") }));

  const h = home.headers || {};
  if (!https || d.blocked) { for (const id of ["hsts", "x_frame", "x_cto", "csp"]) out.push(na(id, d.blocked ? "The website turned our crawler away." : "Security headers only apply over HTTPS.")); }
  else {
    const hsts = h["strict-transport-security"];
    out.push(hsts && /max-age=\s*[1-9]/i.test(hsts) ? result("hsts", "pass", { evidence: { detected: hsts } })
      : result("hsts", "fail", { evidence: { detected: hsts ? `Header present but max-age is 0: ${hsts}` : "No Strict-Transport-Security header on the homepage.", expected: "Strict-Transport-Security: max-age=31536000", actual: hsts || "missing", source: "headers" } }));
    const csp = h["content-security-policy"] || "";
    const xfo = h["x-frame-options"];
    out.push(xfo || /frame-ancestors/i.test(csp) ? result("x_frame", "pass", { evidence: { detected: xfo ? `X-Frame-Options: ${xfo}` : "CSP frame-ancestors" } })
      : result("x_frame", "fail", { evidence: { detected: "Neither X-Frame-Options nor CSP frame-ancestors is set.", expected: "X-Frame-Options: SAMEORIGIN", actual: "missing", source: "headers" } }));
    out.push(/nosniff/i.test(h["x-content-type-options"] || "") ? result("x_cto", "pass", { evidence: { detected: "X-Content-Type-Options: nosniff" } })
      : result("x_cto", "fail", { evidence: { detected: "X-Content-Type-Options is missing.", expected: "nosniff", actual: h["x-content-type-options"] || "missing", source: "headers" } }));
    out.push(csp ? result("csp", "pass", { evidence: { detected: `Content-Security-Policy: ${csp.slice(0, 120)}` } })
      : h["content-security-policy-report-only"] ? result("csp", "warn", { evidence: { detected: "Only a report-only policy is set (not enforced).", expected: "An enforcing Content-Security-Policy", actual: "Content-Security-Policy-Report-Only", source: "headers" } })
      : result("csp", "fail", { evidence: { detected: "No Content-Security-Policy header.", expected: "A Content-Security-Policy header", actual: "missing", source: "headers" } }));
  }

  const ds = d.dnssec;
  if (!d.org) out.push(na("dnssec", "Not a domain name."));
  else if (!ds || ds.signed === null) out.push(na("dnssec", "DNSSEC status couldn't be checked."));
  else out.push(ds.signed ? result("dnssec", "pass", { evidence: { detected: `DS record published for ${d.org} (${ds.source}).` } })
    : result("dnssec", "fail", { evidence: { detected: `No DS record for ${d.org}.`, expected: "DNSSEC enabled", actual: "not signed", source: ds.source } }));
}

function emailChecks(d, out) {
  const e = d.email;
  const ids = ["spf", "dmarc"];
  if (!e) { for (const id of ids) out.push(na(id, "Email checks need a domain name.")); return; }
  const base = { subject: e.domain, source: "dns" };
  const spf = e.spf;
  const mxCount = e.mx.records.length;
  const providerData = { provider: e.provider, mx_count: mxCount };
  const dmarcEnforced = ["quarantine", "reject"].includes(e.dmarc.parsed?.policy);
  if (!spf.measured) out.push(na("spf", `DNS lookup for ${e.domain} failed; SPF not measured.`));
  else if (!spf.records.length && spf.subdomains?.length) out.push(result("spf", "warn", { ...base, severity: dmarcEnforced ? "low" : "medium", data: { ...providerData, subdomains: spf.subdomains },
    evidence: { detected: `${e.domain} itself has no SPF record, but mail is sent from ${spf.subdomains.map(s => s.name).join(", ")}, which has SPF (${spf.subdomains[0].record}).`,
      expected: `SPF on every domain used as a sender, and v=spf1 -all on ${e.domain} if it never sends`, actual: `no SPF record on ${e.domain}`, source: "dns" } }, "spf_root"));
  else if (!spf.records.length) out.push(result("spf", "fail", { ...base, data: providerData,
    evidence: { detected: `No TXT record starting with v=spf1 on ${e.domain}${e.host !== e.domain ? ` (your email domain; ${e.host} is only the web address)` : ""}.${dmarcEnforced && !e.dkim.selectors_found.length ? ` Your DMARC policy is p=${e.dmarc.parsed.policy}, so your own mail can be sent to spam unless it passes DKIM.` : ""}`, expected: "Exactly one SPF record", actual: "No SPF record published", source: "dns" } }));
  else if (spf.records.length > 1) out.push(result("spf", "fail", { ...base, title: CHECKS.spf_multiple.title, data: { records: spf.records, merged: mergedSpf(spf.records) },
    evidence: { detected: `${spf.records.length} SPF records on ${e.domain}.`, expected: "Exactly one SPF record", actual: spf.records.join("  |  "), source: "dns" } }, "spf_multiple"));
  else {
    const p = spf.parsed, record = spf.records[0];
    if (p.errors.length) out.push(result("spf", "fail", { ...base, title: CHECKS.spf_syntax.title, data: { record }, evidence: { detected: p.errors.join(" "), expected: "Valid SPF syntax", actual: record, source: "dns" } }, "spf_syntax"));
    else if (p.all === "+") out.push(result("spf", "fail", { ...base, severity: "critical", title: CHECKS.spf_permissive.title, data: { record }, evidence: { detected: `The record ends in ${p.mechanisms.find(m => m.type === "all")?.raw}.`, expected: "~all or -all", actual: record, source: "dns" } }, "spf_permissive"));
    else if (spf.lookups > 10) out.push(result("spf", "fail", { ...base, title: CHECKS.spf_lookups.title, data: { record, lookups: spf.lookups, tree: spf.tree }, evidence: { detected: `${spf.lookups} DNS lookups needed (limit 10).`, expected: "≤ 10 lookups", actual: String(spf.lookups), source: "dns" } }, "spf_lookups"));
    else if (!p.all && !p.redirect || p.all === "?") out.push(result("spf", "warn", { ...base, severity: "medium", title: "SPF record doesn't tell receivers to reject other senders", data: { record },
      evidence: { detected: p.all === "?" ? "The record ends in ?all (neutral)." : "The record has no 'all' ending.", expected: "~all or -all", actual: record, source: "dns" } }, "spf_permissive"));
    else if (spf.problems?.length) {
      // A target with no (or several) SPF records, or nesting too deep, is a permanent error for receivers; a repeat is only wasteful.
      const permerror = spf.problems.some(x => !/included more than once/.test(x));
      out.push(result("spf", permerror ? "fail" : "warn", { ...base, severity: permerror ? "high" : "low", title: permerror ? CHECKS.spf_include.title : "An SPF include is repeated", data: { record, problems: spf.problems, tree: spf.tree },
        evidence: { detected: spf.problems.join(" "), expected: "Every include: and redirect= target publishes exactly one SPF record, once", actual: record, source: "dns" } }, "spf_include"));
    }
    else out.push(result("spf", "pass", { ...base, evidence: { detected: `${record} (${spf.lookups} lookup${spf.lookups === 1 ? "" : "s"})` } }));

    if (e.provider?.via === "mx" && !spf.includes.includes(e.provider.include) && !p.errors.length) {
      const suggested = record.replace(/\s+([+\-~?]?all)\s*$/i, ` include:${e.provider.include} $1`);
      out.push(result("spf_provider_missing", "warn", { ...base, data: { provider: e.provider, record, suggested: suggested === record ? `${record} include:${e.provider.include}` : suggested },
        evidence: { detected: `MX records point to ${e.provider.name} (${e.provider.evidence}), but SPF has no include:${e.provider.include}.`, expected: `include:${e.provider.include}`, actual: record, source: "dns" } }));
    }
  }

  const dm = e.dmarc;
  if (!dm.measured) out.push(na("dmarc", "DNS lookup for _dmarc failed; DMARC not measured."));
  else if (!dm.records.length && dm.host_record) out.push(result("dmarc", "fail", { ...base, title: `DMARC record is on ${dm.host_domain}, not on your email domain ${e.domain}`, data: { host_record: dm.host_record, host_domain: dm.host_domain },
    evidence: { detected: `A DMARC record exists at _dmarc.${dm.host_domain}, but mail from @${e.domain} is governed by _dmarc.${e.domain}, which has no record.`,
      expected: `A v=DMARC1 record at _dmarc.${e.domain}`, actual: `only at _dmarc.${dm.host_domain}: ${dm.host_record}`, source: "dns" } }, "dmarc_misplaced"));
  else if (!dm.records.length) out.push(result("dmarc", "fail", { ...base, evidence: { detected: `No DMARC record at _dmarc.${e.domain}.`, expected: "One TXT record that starts with v=DMARC1", actual: "No DMARC record published", source: "dns" } }));
  else if (dm.records.length > 1 || dm.parsed?.errors.length) out.push(result("dmarc", "fail", { ...base, title: CHECKS.dmarc_invalid.title, data: { domain: dm.domain, records: dm.records },
    evidence: { detected: dm.records.length > 1 ? `${dm.records.length} DMARC records at _dmarc.${dm.domain}.` : dm.parsed.errors.join(" "), expected: "One valid v=DMARC1 record", actual: dm.records.join("  |  "), source: "dns" } }, "dmarc_invalid"));
  else if (dm.parsed.policy === "none") out.push(result("dmarc", "warn", { ...base, title: CHECKS.dmarc_policy.title, data: { domain: dm.domain, record: dm.records[0] },
    evidence: { detected: `The DMARC record at _dmarc.${dm.domain} is valid, but its policy is "none" (p=none): it only sends reports.`, expected: "p=quarantine or p=reject", actual: dm.records[0], source: "dns" } }, "dmarc_policy"));
  else out.push(result("dmarc", "pass", { ...base, evidence: { detected: `p=${dm.parsed.policy}${dm.parsed.pct < 100 ? ` (applied to ${dm.parsed.pct}% of mail)` : ""} at _dmarc.${dm.domain}` } }));

  if (e.dkim.measured && !e.dkim.selectors_found.length) out.push(result("dkim_unverified", "warn", { ...base, data: { provider: e.provider },
    evidence: { detected: `No DKIM key at the ${e.dkim.selectors_probed.length} common selectors we tested (${e.dkim.selectors_probed.slice(0, 6).join(", ")}…).`, expected: "A DKIM key for your provider's selector", actual: "not found at tested selectors", source: "dns" } }));
  if (e.mx.measured && !mxCount) out.push(result("mx_missing", "warn", { ...base, evidence: { detected: `No MX records on ${e.domain}.`, source: "dns" } }));
}

function domainChecks(d, out) {
  const r = d.rdap;
  if (!r || r.days_left === null) return; // RDAP unavailable for some TLDs: no alert rather than a guess
  const days = r.days_left;
  if (days > 60) { out.push(result("domain_expiry", "pass", { subject: r.domain, evidence: { detected: `Registered until ${r.expires.slice(0, 10)} (${days} days).`, source: "rdap" } })); return; }
  out.push(result("domain_expiry", "fail", { subject: r.domain, severity: days <= 14 ? "critical" : days <= 30 ? "high" : "medium",
    title: days <= 0 ? `The domain ${r.domain} has expired` : `The domain ${r.domain} expires in ${days} days`, data: { registrar: r.registrar },
    evidence: { detected: `Registry expiry date ${r.expires.slice(0, 10)}.`, expected: "More than 60 days left, auto-renew on", actual: `${days} days left`, source: "rdap" } }));
}

function technicalChecks(d, out, audit) {
  const home = d.home, hp = home.page;
  const rb = d.robots;
  if (!rb?.measured) { out.push(na("robots_missing", "robots.txt couldn't be fetched.")); out.push(na("robots_blocked", "robots.txt couldn't be fetched.")); }
  else if (rb.serverError) {
    out.push(na("robots_missing", `robots.txt returned a server error (HTTP ${rb.status}).`));
    out.push(result("robots_blocked", "fail", { severity: "high", title: "robots.txt returns a server error, so search engines may stop crawling",
      evidence: { detected: `https://${d.host}/robots.txt returned HTTP ${rb.status}. Google treats a robots.txt that fails with a 5xx error as "don't crawl anything" until it loads again.`,
        expected: "HTTP 200 (or 404 if you have no rules)", actual: `HTTP ${rb.status}`, source: "crawl" } }));
  }
  else if (!rb.found) { out.push(result("robots_missing", "fail", { evidence: { detected: `https://${d.host}/robots.txt returned ${rb.status || "an error"}.`, expected: "A robots.txt file", actual: String(rb.status), source: "crawl" } })); out.push(result("robots_blocked", "pass", { evidence: { detected: "No robots.txt, so nothing is blocked." } })); }
  else {
    out.push(result("robots_missing", "pass", { evidence: { detected: "robots.txt found." } }));
    const google = robotsAllows(rb.parsed, "Googlebot", "/"), others = robotsAllows(rb.parsed, "heyranks-any-crawler", "/");
    out.push(!google ? result("robots_blocked", "fail", { evidence: { detected: `robots.txt disallows "/" for Googlebot${others ? "" : " and all other crawlers"}.`, expected: "Allow: / for Googlebot", actual: "Disallow: /", source: "robots.txt" } })
      : !others ? result("robots_blocked", "warn", { severity: "high", title: "robots.txt blocks every crawler except Googlebot", evidence: { detected: "The 'User-agent: *' group disallows \"/\"; Googlebot has its own group that allows crawling.", expected: "Bing and other search engines allowed too", actual: "Disallow: / for *", source: "robots.txt" } })
      : result("robots_blocked", "pass", { evidence: { detected: "Googlebot and other crawlers may crawl the homepage." } }));
  }

  const sm = d.sitemap;
  if (!sm?.measured) out.push(na("sitemap", "Sitemap couldn't be fetched."));
  else out.push(sm.valid ? result("sitemap", "pass", { evidence: { detected: `${sm.files.length} sitemap file${sm.files.length === 1 ? "" : "s"}, ${sm.urls.length} URL${sm.urls.length === 1 ? "" : "s"} (${sm.files[0]}).` } })
    : result("sitemap", "fail", { evidence: { detected: sm.found ? "A sitemap URL responded but isn't valid sitemap XML." : "No sitemap at /sitemap.xml, /sitemap_index.xml or in robots.txt.", expected: "A valid XML sitemap", actual: sm.found ? "invalid" : "missing", source: "crawl" } }));

  const headerNoindex = /noindex|none/i.test(home.headers?.["x-robots-tag"] || "");
  if (!hp && !headerNoindex) out.push(na("noindex_home", "The homepage HTML couldn't be read."));
  else out.push(hp?.noindex || headerNoindex
    ? result("noindex_home", "fail", { evidence: { detected: headerNoindex ? `X-Robots-Tag header: ${home.headers["x-robots-tag"]}` : `<meta name="robots" content="${hp.robots}">`, expected: "index (no noindex)", actual: "noindex", source: "crawl" } })
    : result("noindex_home", "pass", { evidence: { detected: "Homepage is indexable." } }));

  const html = d.pages.filter(r => r.page && r.status === 200);
  const indexable = html.filter(r => !r.page.noindex);
  out.push(pageCheck("canonical", indexable, p => (p.canonical ? null : { actual: "no canonical tag" }), { expected: '<link rel="canonical"> on every page' }));

  if (!audit) return;
  const byUrl = new Map();
  for (const r of d.pages) { byUrl.set(r.url, r); if (r.final_url) byUrl.set(r.final_url, r); }
  for (const l of d.links?.internal || []) if (!byUrl.has(l.url)) byUrl.set(l.url, l);

  // A broken page that is also linked internally is reported once, under broken links / server errors.
  const inbound = d.inbound || new Map();
  const linkedBroken = url => (inbound.get(url) || []).length > 0 && (byUrl.get(url)?.status >= 400 || byUrl.get(url)?.status === 0);
  const smChecks = (d.sitemapChecks || []).filter(s => !linkedBroken(s.url));
  if (!d.sitemapChecks?.length) out.push(na("sitemap_errors", "No sitemap URLs were checked."));
  else out.push(pageCheck("sitemap_errors", smChecks.map(s => ({ ...s, page: {} })), (p, s) => {
    if (!s.status || s.status >= 400) return { actual: s.status ? `HTTP ${s.status}` : "no response" };
    if (s.redirects > 0) return { actual: `redirects to ${s.final_url}` };
    if (s.noindex) return { actual: "noindex" };
    return null;
  }, { expected: "Every sitemap URL returns 200 and is indexable" }));

  const noidx = html.filter(r => r.page.noindex && !r.isHome);
  if (noidx.length) out.push(result("noindex_pages", "warn", { items: noidx.slice(0, 50).map(r => ({ url: r.final_url, actual: r.page.robots })), evidence: { detected: `${noidx.length} page${noidx.length === 1 ? "" : "s"} marked noindex.${d.sitemapChecks?.length && !d.sitemapChecks.some(s => s.noindex) ? ` ${noidx.length === 1 ? "It isn't" : "None of them is"} in the part of your sitemap we checked, so this may be on purpose.` : ""}`, source: "crawl" } }));

  out.push(pageCheck("canonical_conflict", indexable, (p, r) => {
    if (!p.canonical) return null;
    if (!sameSite(p.canonical, d.host)) return { actual: `points to another domain: ${p.canonical}`, home: r.isHome };
    if (r.final_url.startsWith("https://") && p.canonical.startsWith("http://")) return { actual: `points to http://: ${p.canonical}`, home: r.isHome };
    const target = byUrl.get(p.canonical);
    if (target && target.status && (target.status >= 400 || (target.redirects || 0) > 0)) return { actual: `points to ${p.canonical} (${target.status >= 400 ? `HTTP ${target.status}` : "a redirect"})`, home: r.isHome };
    if (r.isHome && new URL(p.canonical).pathname !== new URL(r.final_url).pathname) return { actual: `homepage canonical is ${p.canonical}`, home: true };
    return null;
  }, { expected: "Each page's canonical is its own final URL" }));

  // Broken links / errors / chains: link targets (crawled pages and HEAD-checked URLs) that some page links to.
  const targets = [...new Map([...d.pages, ...(d.links?.internal || [])].map(t => [t.url, t])).values()]
    .filter(t => (inbound.get(t.url) || []).length || t.url === d.home.url);
  const broken = targets.filter(t => t.status >= 400 && t.status < 500 && t.status !== 401 && t.status !== 403 && t.status !== 429);
  out.push(broken.length
    ? result("broken_links", broken.length >= 5 || broken.some(t => (inbound.get(t.url) || []).includes(d.home.final_url)) ? "fail" : "warn", {
      credit: Math.max(0, 1 - broken.length / Math.max(10, targets.length)),
      severity: broken.length >= 5 || broken.some(t => (inbound.get(t.url) || []).includes(d.home.final_url)) ? "high" : "medium",
      items: broken.slice(0, 50).map(t => ({ url: t.url, actual: `HTTP ${t.status}`, from: (inbound.get(t.url) || []).slice(0, 5) })),
      evidence: { detected: `${broken.length} of the ${targets.length} internal addresses we checked return${broken.length === 1 ? "s" : ""} an error.`, expected: "The page opens normally (HTTP 200)", actual: `HTTP ${broken[0].status}`, source: "crawl" } })
    : result("broken_links", "pass", { evidence: { detected: `${targets.length} internal URLs checked, none broken.` } }));

  // Only failures that mean "the server didn't serve the page": not certificate, DNS or private-address errors (reported elsewhere).
  const errors = targets.filter(t => t.status >= 500 || (t.status === 0 && ["timeout", "refused", "network"].includes(t.error)));
  out.push(errors.length
    ? result("server_errors", "fail", { credit: Math.max(0, 1 - errors.length / Math.max(10, targets.length)), items: errors.slice(0, 50).map(t => ({ url: t.url, actual: t.status ? `HTTP ${t.status}` : t.error, from: (inbound.get(t.url) || []).slice(0, 3) })),
      evidence: { detected: `${errors.length} URL${errors.length === 1 ? "" : "s"} failed with a server error or timeout.`, expected: "The page opens normally (HTTP 200)", source: "crawl" } })
    : result("server_errors", "pass", { evidence: { detected: "No server errors or timeouts." } }));

  const chains = targets.filter(t => (t.redirects || 0) >= 2);
  out.push(chains.length
    ? result("redirect_chains", "warn", { credit: Math.max(0, 1 - chains.length / Math.max(10, targets.length)), items: chains.slice(0, 50).map(t => ({ url: t.url, actual: (t.chain || []).map(c => `${c.url} (${c.status})`).join(" → ") })),
      evidence: { detected: `${chains.length} internal link${chains.length === 1 ? " redirects" : "s redirect"} more than once.`, expected: "At most one redirect", source: "crawl" } })
    : result("redirect_chains", "pass", { evidence: { detected: "No redirect chains." } }));

  const dupGroups = (key, records) => {
    const g = new Map();
    for (const r of records) { const k = key(r.page); if (k) g.set(k, [...(g.get(k) || []), r]); }
    return [...g.values()].filter(x => x.length > 1);
  };
  const dupCheck = (id, key, label) => {
    if (indexable.length < 2) return out.push(na(id, "Needs at least two indexable pages."));
    const groups = dupGroups(key, indexable);
    const affected = groups.flat();
    out.push(groups.length
      ? result(id, affected.length / indexable.length <= 0.2 ? "warn" : "fail", { credit: 1 - affected.length / indexable.length,
        items: affected.slice(0, 50).map(r => ({ url: r.final_url, actual: `${label}: "${(r.page[label.toLowerCase()] || "").trim().slice(0, 90)}"` })),
        evidence: { detected: groups.length === 1 ? `${affected.length} pages share the same ${label.toLowerCase()}.` : `${affected.length} pages share ${groups.length} ${label.toLowerCase()}s between them.`, expected: `A unique ${label.toLowerCase()} per page`, source: "crawl" } })
      : result(id, "pass", { evidence: { detected: `${indexable.length} pages, all unique.` } }));
  };
  dupCheck("duplicate_titles", p => p.title?.trim().toLowerCase() || null, "Title");
  dupCheck("duplicate_descriptions", p => p.description?.trim().toLowerCase() || null, "Description");

  const content = indexable.filter(r => r.page.words >= 50 && r.page.minhash);
  const clusters = [];
  for (let i = 0; i < content.length; i++) for (let j = i + 1; j < content.length; j++) {
    const a = content[i].page, b = content[j].page;
    const sim = a.text_hash === b.text_hash ? 1 : similarity(a.minhash, b.minhash);
    if (sim >= 0.9) clusters.push({ a: content[i].final_url, b: content[j].final_url, sim });
  }
  if (content.length < 2) out.push(na("duplicate_content", "Needs at least two pages with text."));
  else {
    const urls = new Set(clusters.flatMap(c => [c.a, c.b]));
    out.push(clusters.length ? result("duplicate_content", urls.size / content.length <= 0.2 ? "warn" : "fail", { credit: 1 - urls.size / content.length,
      items: clusters.slice(0, 50).map(c => ({ url: c.a, actual: `${Math.round(c.sim * 100)}% the same as ${c.b}` })),
      evidence: { detected: `${clusters.length} pair${clusters.length === 1 ? "" : "s"} of pages with ≥90% identical text.`, expected: "Distinct content on every page", source: "crawl (MinHash estimate)" } })
      : result("duplicate_content", "pass", { evidence: { detected: `${content.length} pages compared, no duplicates.` } }));
  }

  if (!d.crawlComplete) out.push(na("orphan_pages", "The page limit was reached before every link was followed, so orphans can't be identified reliably."));
  else if (!sm?.urls?.length) out.push(na("orphan_pages", "No sitemap URLs to compare against."));
  else {
    // Match regardless of www / trailing slash, and through redirects we observed (sitemap URL -> final URL).
    const key = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, "") + (x.pathname.replace(/\/+$/, "") || "/") + x.search; } catch { return u; } };
    const finalOf = new Map([...(d.links?.internal || []), ...(d.sitemapChecks || [])].filter(t => t.final_url).map(t => [t.url, t.final_url]));
    const linked = new Set(d.pages.flatMap(r => (r.page?.links.internal || []).flatMap(l => [key(l.url), key(finalOf.get(l.url) || l.url)])));
    const homeKey = key(d.home.final_url || d.home.url);
    const orphans = sm.urls.filter(u => sameSite(u, d.host) && !linked.has(key(u)) && !linked.has(key(finalOf.get(u) || u)) && key(u) !== homeKey && key(finalOf.get(u) || u) !== homeKey);
    out.push(orphans.length ? result("orphan_pages", "warn", { credit: Math.max(0, 1 - orphans.length / Math.max(10, sm.urls.length)), items: orphans.slice(0, 50).map(u => ({ url: u, actual: "in sitemap, no internal links found" })),
      evidence: { detected: `${orphans.length} sitemap URL${orphans.length === 1 ? " is" : "s are"} not linked from any crawled page.`, source: "crawl + sitemap" } })
      : result("orphan_pages", "pass", { evidence: { detected: "Every sitemap URL is linked from a crawled page." } }));
  }

  out.push(pageCheck("url_structure", html.filter(r => !r.isHome), (p, r) => {
    const u = new URL(r.final_url), probs = [];
    if (r.final_url.length > 115) probs.push(`${r.final_url.length} characters`);
    if (/[A-Z]/.test(u.pathname)) probs.push("upper-case letters");
    if (/_/.test(u.pathname)) probs.push("underscores");
    if ([...u.searchParams.keys()].length > 2) probs.push(`${[...u.searchParams.keys()].length} query parameters`);
    return probs.length ? { actual: probs.join(", ") } : null;
  }, { expected: "Short, lower-case, hyphenated paths" }));

  out.push(pageCheck("deep_pages", html, (p, r) => (r.depth != null && r.depth < 99 && r.depth > 3 ? { actual: `${r.depth} clicks from the homepage` } : null), { expected: "≤ 3 clicks from the homepage" }));

  const ext = d.links?.external || [];
  // 403 / 429 / timeouts are often bot protection, so only definite failures count: not found, gone, or a domain that doesn't exist.
  const extBroken = ext.filter(t => t.status === 404 || t.status === 410 || t.error === "dns");
  if (!ext.length) out.push(na("broken_external", "No outbound links were checked."));
  else out.push(extBroken.length ? result("broken_external", "warn", { credit: 1 - extBroken.length / ext.length,
    items: extBroken.slice(0, 50).map(t => ({ url: t.url, actual: t.status ? `HTTP ${t.status}` : "domain doesn't resolve", from: (inbound.get(t.url) || []).slice(0, 3) })),
    evidence: { detected: ext.length === 1 ? "The one link to another website we checked is broken." : `${extBroken.length} of the ${ext.length} links to other websites we checked ${extBroken.length === 1 ? "is" : "are"} broken.`, expected: "Working links", source: "crawl" } })
    : result("broken_external", "pass", { evidence: { detected: `${ext.length} outbound links checked.` } }));

  const js = html.filter(r => !r.isHome && r.page.words < 50 && r.page.scripts >= 8);
  if (js.length) out.push(result("js_rendered", "warn", { items: js.slice(0, 50).map(r => ({ url: r.final_url, actual: `${r.page.words} words in HTML, ${r.page.scripts} scripts` })), evidence: { detected: `${js.length} page${js.length === 1 ? "" : "s"} with almost no text in the HTML.`, source: "crawl" } }));
}

function onpageChecks(d, out) {
  const recs = d.pages.filter(r => r.page && r.status === 200 && !r.page.noindex);
  if (!recs.length) { for (const id of ["title", "desc", "h1", "heading_order", "img_alt"]) out.push(na(id, "No indexable HTML page was read.")); }
  else {
    const shorter = titleShortener(recs.map(r => r.page.title || ""), d.home.page?.og?.site_name);
    // Google doesn't publish a hard limit and shows ~60-70 characters depending on width, so a title is only
    // "too long" past 70. Length problems are minor next to a missing title, so they never rank above low.
    out.push(pageCheck("title", recs, (p, r) => {
      const t = p.title || "";
      if (!t) return { actual: "missing", kind: "missing", home: r.isHome };
      if (t.length < 10) return { actual: `"${t.slice(0, 80)}" (${t.length} characters)`, kind: "short", home: r.isHome };
      if (t.length > TITLE_MAX) return { actual: `"${t.slice(0, 80)}…" (${t.length} characters)`, kind: "long", home: r.isHome, suggest: shorter(t, r.isHome) };
      return null;
    }, { expected: `A unique title of 10–${TITLE_MAX} characters`, severityFor: lengthSeverity("title"), soften: true,
      titleFor: lengthTitle({ missing: "Page title missing", short: "Page title too short", long: "Page title may be cut off in Google", mixed: "Missing or badly sized page titles" }) }));
    out.push(pageCheck("desc", recs, (p, r) => {
      const t = p.description || "";
      if (!t) return { actual: "missing", kind: "missing", home: r.isHome };
      if (t.length < 50) return { actual: `${t.length} characters`, kind: "short", home: r.isHome };
      if (t.length > DESC_MAX) return { actual: `${t.length} characters`, kind: "long", home: r.isHome };
      return null;
    }, { expected: `A meta description of 50–${DESC_MAX} characters`, severityFor: lengthSeverity("desc"), soften: true,
      titleFor: lengthTitle({ missing: "Meta description missing", short: "Meta description too short", long: "Meta description may be cut off in Google", mixed: "Missing or badly sized meta descriptions" }) }));
    out.push(pageCheck("h1", recs, (p, r) => (p.h1.length === 1 ? null : { actual: p.h1.length ? `${p.h1.length} H1 headings` : "no H1", home: r.isHome, h1s: p.h1.slice(0, 4).map(t => t.slice(0, 100)) }), { expected: "Exactly one <h1>" }));
    out.push(pageCheck("heading_order", recs, p => {
      for (let i = 1; i < p.headings.length; i++) if (p.headings[i].level - p.headings[i - 1].level > 1) return { actual: `H${p.headings[i - 1].level} → H${p.headings[i].level} ("${p.headings[i].text.slice(0, 50)}")`, skip: { from: p.headings[i - 1].level, to: p.headings[i].level, text: p.headings[i].text.slice(0, 80) } };
      return null;
    }, { expected: "No skipped heading levels" }));
    out.push(pageCheck("img_alt", recs.filter(r => r.page.images.total), (p, r) => (p.images.missing_alt_count ? { actual: `${p.images.missing_alt_count} of ${p.images.total} images have no description`, examples: p.images.missing_alt.slice(0, 3), home: r.isHome } : null),
      { expected: "An alt attribute on every <img>" }));
  }
  const og = d.home.page?.og;
  if (!og) out.push(na("og", "Homepage not readable."));
  else out.push(og.title && og.image ? result("og", "pass", { evidence: { detected: `og:title "${og.title.slice(0, 60)}" with an image.` } })
    : og.title ? result("og", "warn", { evidence: { detected: "og:title is set but there's no og:image.", expected: "og:title, og:description, og:image", actual: "og:image missing", source: "crawl" } })
    : result("og", "fail", { evidence: { detected: "No og:title on the homepage.", expected: "og:title, og:description, og:image", actual: "missing", source: "crawl" } }));
}

/** Almost no words in the page's code, though scripts may add some later. */
const needsJs = p => p.words < 50 && (p.scripts > 0 || !!p.quality?.scripted);

function contentChecks(d, out, audit) {
  const recs = d.pages.filter(r => r.page && r.status === 200 && !r.page.noindex && !UTILITY_PATH.test(new URL(r.final_url).pathname));
  const long = recs.filter(r => !(r.isHome && needsJs(r.page))); // reported once, as readable_without_js
  if (!long.length) out.push(na("thin_content", recs.length ? "Covered by the check for text that needs JavaScript." : "No content page was read."));
  else out.push(pageCheck("thin_content", long, (p, r) => (p.words < 300 ? { actual: `${p.words} words`, home: r.isHome } : null), { expected: "At least 300 words of useful text" }));
  if (!audit) return;

  const tokens = s => new Set(String(s || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2));
  const jac = (a, b) => { const i = [...a].filter(x => b.has(x)).length; return i / (a.size + b.size - i || 1); };
  const pairs = [];
  for (let i = 0; i < recs.length; i++) for (let j = i + 1; j < recs.length; j++) {
    const a = recs[i].page, b = recs[j].page;
    if (!a.title || !b.title || a.title.toLowerCase() === b.title.toLowerCase()) continue; // identical titles: duplicate_titles covers it
    const ta = tokens(a.title), tb = tokens(b.title);
    if (ta.size < 2 || tb.size < 2) continue;
    const sameH1 = a.h1[0] && a.h1[0].toLowerCase() === (b.h1[0] || "").toLowerCase();
    if (jac(ta, tb) >= 0.8 || sameH1) pairs.push({ url: recs[i].final_url, actual: `competes with ${recs[j].final_url} ("${a.title.slice(0, 50)}" / "${b.title.slice(0, 50)}")` });
  }
  if (recs.length < 2) out.push(na("cannibalization", "Needs at least two content pages."));
  else out.push(pairs.length ? result("cannibalization", "warn", { credit: Math.max(0, 1 - pairs.length / recs.length), items: pairs.slice(0, 50), evidence: { detected: `${pairs.length} pair${pairs.length === 1 ? "" : "s"} of pages with near-identical titles or H1s.`, source: "crawl" } })
    : result("cannibalization", "pass", { evidence: { detected: "No competing page pairs found." } }));

  const cutoff = Date.now() - 2 * 365 * 864e5;
  // Newest parseable date on the page; pages without one are never called stale.
  const latest = r => { const t = r.page.dates.map(x => Date.parse(x)).filter(Number.isFinite); return t.length ? Math.max(...t) : null; };
  const stale = recs.filter(r => r.page.dates.length && latest(r) !== null && latest(r) < cutoff);
  if (stale.length) out.push(result("stale_content", "warn", { items: stale.slice(0, 50).map(r => ({ url: r.final_url, actual: `last dated ${new Date(latest(r)).toISOString().slice(0, 10)}` })), evidence: { detected: `${stale.length} page${stale.length === 1 ? "" : "s"} dated more than 2 years ago.`, source: "page dates" } }));
}

function aiChecks(d, out) {
  const rb = d.robots;
  if (!rb?.measured) out.push(na("ai", "robots.txt couldn't be fetched."));
  else if (rb.serverError) out.push(na("ai", "robots.txt returned a server error (reported under Technical SEO)."));
  else {
    const blocks = b => rb.found && !robotsAllows(rb.parsed, b, "/");
    const blocked = AI_BOTS.filter(blocks), training = AI_TRAINING_BOTS.filter(blocks);
    out.push(blocked.length ? result("ai", "fail", { severity: "high", data: { blocked }, evidence: { detected: `robots.txt blocks: ${botNames(blocked)}.`, expected: "AI search crawlers allowed (unless you block them on purpose)", actual: `${blocked.length} of ${AI_BOTS.length} blocked`, source: "robots.txt" } })
      : result("ai", "pass", { evidence: { detected: `${AI_BOTS.join(", ")} may crawl the site.${training.length ? ` ${training.join(" and ")} ${training.length > 1 ? "are" : "is"} blocked; that only stops AI training, not AI search answers, so it's your choice.` : ""}` } }));
  }
  const l = d.llms;
  if (!l?.measured) out.push(na("llms", "llms.txt couldn't be fetched."));
  else out.push(l.found ? result("llms", "pass", { evidence: { detected: "llms.txt found." } }) : result("llms", "fail", { evidence: { detected: `https://${d.host}/llms.txt not found.`, expected: "A Markdown llms.txt", actual: "missing", source: "crawl" } }));

  const ld = d.home.page?.jsonld;
  if (!ld) { out.push(na("schema", "Homepage not readable.")); return; }
  if (!ld.types.length) out.push(result("schema", "fail", { evidence: { detected: ld.errors.length ? `JSON-LD present but unreadable: ${ld.errors[0]}` : "No JSON-LD structured data on the homepage.", expected: "Organization / LocalBusiness JSON-LD", actual: ld.errors.length ? "invalid JSON" : "not found", source: "crawl" } }));
  else {
    out.push(result("schema", "pass", { evidence: { detected: `Types: ${ld.types.slice(0, 8).join(", ")}` } }));
    const identity = t => isBusinessType(t) || t === "Person" || t === "Brand";
    out.push(ld.types.some(t => identity(t)) ? result("schema_identity", "pass", { evidence: { detected: ld.types.filter(t => identity(t)).join(", ") } })
      : result("schema_identity", "fail", { evidence: { detected: `Types found: ${ld.types.join(", ")}.`, expected: "Organization or LocalBusiness", actual: "no identity type", source: "crawl" } }));
  }
}

const fmtMs = ms => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
function performanceChecks(d, out, audit) {
  const m = d.psi?.mobile;
  if (!m) { for (const id of ["perf_score", "lcp", "cls", "inp", "tbt", "slow_server"]) out.push(na(id, d.psi?.error || "Google PageSpeed Insights didn't return a result.")); return; }
  const s = m.scores.performance;
  if (s === null) out.push(na("perf_score", "No performance score returned."));
  else out.push(result("perf_score", s >= 90 ? "pass" : s >= 50 ? "warn" : "fail", { credit: s / 100, severity: s < 50 ? "high" : "medium", data: { opportunities: m.opportunities },
    evidence: { detected: `Lighthouse mobile performance ${s}/100 (lab test${m.lighthouse_version ? `, Lighthouse ${m.lighthouse_version}` : ""}).`, expected: "90 or more out of 100", actual: `${s}/100`, source: "PageSpeed Insights (lab)" } }));
  const metric = (id, field, lab, good, poor, fmt, unitLabel) => {
    const v = field ?? lab;
    if (v === null || v === undefined) return out.push(na(id, `${unitLabel} not available.`));
    const src = field !== null && field !== undefined ? `real Chrome users, 75th percentile (${m.field.source === "url" ? "this page" : "whole origin"})` : "Lighthouse lab test, mobile";
    out.push(result(id, v <= good ? "pass" : v <= poor ? "warn" : "fail", { evidence: { detected: `${unitLabel}: ${fmt(v)} (${src}).`, expected: `≤ ${fmt(good)}`, actual: fmt(v), source: field != null ? "Chrome UX Report (field)" : "Lighthouse (lab)" } }));
  };
  metric("lcp", m.field?.lcp_ms, m.lab.lcp_ms, 2500, 4000, fmtMs, "Largest Contentful Paint");
  metric("cls", m.field?.cls, m.lab.cls, 0.1, 0.25, v => v.toFixed(2), "Cumulative Layout Shift");
  if (m.field?.inp_ms == null) out.push(na("inp", "Not enough real-user data in the Chrome UX Report for INP."));
  else metric("inp", m.field.inp_ms, null, 200, 500, fmtMs, "Interaction to Next Paint");
  metric("tbt", null, m.lab.tbt_ms, 200, 600, fmtMs, "Total Blocking Time");
  metric("slow_server", m.field?.ttfb_ms, m.lab.ttfb_ms, 800, 1800, fmtMs, "Time until your server starts to answer");
  if (audit) {
    const a = m.scores.accessibility;
    if (a === null || a === undefined) out.push(na("a11y_score", "Lighthouse accessibility score not returned."));
    else out.push(result("a11y_score", a >= 90 ? "pass" : a >= 70 ? "warn" : "fail", { credit: a / 100, data: { failures: m.a11y_failures },
      evidence: { detected: `Lighthouse accessibility ${a}/100 (automated checks only).`, expected: "90 or more out of 100", actual: `${a}/100`, source: "PageSpeed Insights (lab)" } }));
  }
}

function uxChecks(d, out) {
  const hp = d.home.page;
  if (!hp) { out.push(na("viewport", "Homepage not readable.")); out.push(na("lang", "Homepage not readable.")); return; }
  out.push(hp.viewport ? result("viewport", "pass", { evidence: { detected: "Viewport meta tag present." } }) : result("viewport", "fail", { evidence: { detected: "No <meta name=\"viewport\"> on the homepage.", expected: "width=device-width, initial-scale=1", actual: "missing", source: "crawl" } }));
  out.push(hp.lang ? result("lang", "pass", { evidence: { detected: `<html lang="${hp.lang}">` } }) : result("lang", "fail", { evidence: { detected: "<html> has no lang attribute.", expected: 'lang="en" (or your language)', actual: "missing", source: "crawl" } }));
  const withForms = d.pages.filter(r => r.page?.forms.fields);
  if (withForms.length) out.push(pageCheck("form_labels", withForms, p => (p.forms.unlabelled ? { actual: `${p.forms.unlabelled} of ${p.forms.fields} fields have no label`, fields: p.forms.unlabelled_fields || [] } : null), { expected: "A label for every form field" }));
}

function conversionChecks(d, out) {
  const hp = d.home.page;
  if (!hp) { for (const id of ["cta", "contact_info", "trust_signals", "analytics", "privacy_link"]) out.push(na(id, "Homepage not readable.")); return; }
  const c = hp.conversion, any = f => d.pages.some(r => r.page && f(r.page));
  out.push(c.cta.length || c.phones || c.whatsapp || hp.forms.count ? result("cta", "pass", { evidence: { detected: c.cta.length ? `Calls to action: ${c.cta.slice(0, 3).map(t => `"${t}"`).join(", ")}` : "A form or phone link is on the homepage." } })
    : result("cta", "fail", { evidence: { detected: "No button or link with action wording, no form and no phone link on the homepage.", expected: "A clear primary action", actual: "none detected", source: "crawl (text only)" } }));
  out.push(c.phones || c.emails || c.whatsapp || c.contact_link ? result("contact_info", "pass", { evidence: { detected: [c.phones && "phone link", c.emails && "email link", c.whatsapp && "WhatsApp link", c.contact_link && "contact page link"].filter(Boolean).join(", ") } })
    : result("contact_info", "fail", { evidence: { detected: "No tel:, mailto:, WhatsApp or contact-page link on the homepage.", expected: "At least one way to get in touch", actual: "none detected", source: "crawl" } }));
  out.push(any(p => p.conversion.trust) ? result("trust_signals", "pass", { evidence: { detected: "Reviews, testimonials or similar proof found." } })
    : result("trust_signals", "fail", { evidence: { detected: "No testimonial/review wording or Review schema found.", expected: "Visible social proof", actual: "none detected", source: "crawl (text only)" } }));
  out.push(hp.analytics.length ? result("analytics", "pass", { evidence: { detected: hp.analytics.join(", ") } })
    : result("analytics", "fail", { evidence: { detected: "No common analytics tool found in the homepage or its own scripts.", expected: "An analytics tool", actual: "none detected", source: "crawl" } }));
  out.push(any(p => p.conversion.privacy_link) ? result("privacy_link", "pass", { evidence: { detected: "Privacy policy linked." } })
    : result("privacy_link", "fail", { evidence: { detected: "No link containing 'privacy' found.", expected: "A privacy policy link", actual: "none", source: "crawl" } }));
}

// "Home", "Welcome", "Welcome to Acme": a headline that tells a reader nothing about what the business does.
const EMPTY_H1 = /^(welcome( to( \S+){1,2})?|home ?page|home|hello|hi|untitled|index|main|coming soon)[\s!.|–-]*$/i;
const EMPTY_TITLE = /^(home ?page|home|welcome|index|untitled)\s*([|–—:·•-].*)?$/i;
const NOT_A_SERVICE_PAGE = /\/(about|our-story|our-team|team|blog|news|faqs?|pricing|prices|plans|gallery|careers?|press|media|testimonials?|reviews?|refund|shipping|returns?|index|home)(\/|$|[-.?])/i;
const FILE_URL = /\.(pdf|jpe?g|png|webp|gif|svg|zip|docx?|xlsx?|mp4)$/i;

/**
 * Whether an AI assistant or a customer reading the homepage can tell what the business does, where, when, for how
 * much, and whether others vouch for it. Judged on the homepage, because that's what both read first; something
 * found only on another crawled page earns half. A check that doesn't apply (opening hours for an online-only
 * business, an untappable phone number when none is shown) or that another check already covers isn't reported.
 */
function clarityChecks(d, out) {
  const ids = ["ai_snippets", "schema_contact", "site_name", "profiles_linked", "faq", "headline_clear", "location_named", "subheadings",
    "about_page", "service_pages", "prices_shown", "reviews_linked", "location_shown", "opening_hours", "tap_to_call"];
  const hp = d.home.page, s = hp?.signals;
  if (!s) { for (const id of ids) out.push(na(id, "Homepage not readable.")); return; }
  const ld = hp.jsonld, biz = ld.business, c = hp.conversion;
  const yes = (id, detected) => out.push(result(id, "pass", { evidence: { detected } }));
  const no = (id, detected, expected, x = {}) => out.push(result(id, x.status || "fail", { ...x, evidence: { detected, expected, actual: x.actual || "not found", source: "crawl" } }));

  // ── readable from the <head> and JSON-LD, whatever the page text looks like
  const header = /\bnosnippet\b|max-snippet\s*:\s*0\b/i.test(d.home.headers?.["x-robots-tag"] || "");
  if (s.no_snippet || header) no("ai_snippets", `The homepage tells search engines not to quote it (${header ? `X-Robots-Tag: ${d.home.headers["x-robots-tag"]}` : `robots meta tag: ${hp.robots}`}).`, "No nosnippet or max-snippet:0 rule", { actual: "quoting blocked" });
  else yes("ai_snippets", "No nosnippet or max-snippet:0 rule on the homepage.");

  const local = ld.types.some(t => isLocalType(t)), online = !local && ld.types.some(isOnlineType);
  if (ld.types.some(isBusinessType)) { // no business markup at all is already reported by schema / schema_identity
    const missing = [!(ld.facts.telephone || ld.facts.email || biz.contact_point) && "phone or email", local && !ld.facts.address && "address"].filter(Boolean);
    if (!missing.length) yes("schema_contact", [ld.facts.telephone, ld.facts.address].filter(Boolean).join("; ") || "Contact details present.");
    else no("schema_contact", `Your structured data names the business but has no ${missing.join(" and no ")}.`, local ? "telephone (or email) and address" : "telephone, email or contactPoint", { actual: `missing: ${missing.join(", ")}`, status: local && missing.length === 1 ? "warn" : "fail" });
  }

  const name = hp.og.site_name || biz.site_name || ld.facts.name;
  if (name) yes("site_name", `Business name stated as "${name}".`);
  else no("site_name", "No og:site_name tag, and no business or website name in structured data.", 'og:site_name, or "name" in WebSite / Organization structured data');

  const english = !hp.lang || /^en\b/i.test(hp.lang); // wording checks only know English
  const firstH1 = hp.h1.filter(Boolean), title = hp.title || "";
  if (english && (firstH1.length || title)) { // a missing title or H1 has its own check
    const h1Empty = firstH1.length > 0 && firstH1.every(t => EMPTY_H1.test(t)), titleEmpty = EMPTY_TITLE.test(title);
    const said = [titleEmpty && `title "${title.slice(0, 70)}"`, h1Empty && `main heading "${firstH1[0].slice(0, 70)}"`].filter(Boolean);
    if (!said.length) yes("headline_clear", `"${(firstH1[0] || title).slice(0, 100)}"`);
    else no("headline_clear", `Your ${said.join(" and your ")} ${said.length > 1 ? "don't" : "doesn't"} say what you do.`, "What you do, and where, in the first words", { actual: said.join("; "), status: said.length > 1 ? "fail" : "warn" });
  }
  if (local && biz.locality) { // only when the site itself tells us its town
    const where = [title, hp.description, ...firstH1].join(" | ");
    if (askedCity(where, biz.locality)) yes("location_named", `${biz.locality} is named in the title, description or main heading.`);
    else no("location_named", `Your structured data says you're in ${biz.locality}, but the homepage's title, description and main heading never mention it.`, `"${biz.locality}" in the title or main heading`, { actual: `title: "${title.slice(0, 70)}"` });
  }

  // ── need readable text. A nearly empty page is already reported (thin_content / js_rendered), so it isn't blamed 10 more times.
  if (hp.words < 50) { for (const id of ids.filter(id => !out.some(r => r.id === id) && CHECKS[id].needs_text)) out.push(na(id, "The homepage has almost no readable text, so this couldn't be judged.")); return; }

  if (s.profiles.length >= 2) yes("profiles_linked", `Linked: ${s.profiles.slice(0, 6).join(", ")}.`);
  else no("profiles_linked", s.profiles.length ? `Only one profile is linked (${s.profiles[0]}).` : "No link to any profile of your business on another site (Google, Facebook, Instagram, LinkedIn, Justdial…).", "Links to at least 2 of your own profiles", { status: s.profiles.length ? "warn" : "fail", actual: `${s.profiles.length} linked` });

  if (s.faq || s.questions >= 3) yes("faq", s.questions ? `${s.questions} question${s.questions === 1 ? "" : "s"} used as heading${s.questions === 1 ? "" : "s"} on the homepage.` : "FAQ section, page or markup found.");
  else no("faq", s.questions ? `Only ${s.questions} customer question${s.questions === 1 ? " is" : "s are"} answered on the homepage.` : "No FAQ, and no heading written as a question a customer would ask.", "At least 3 real customer questions with short answers, or a linked FAQ page", { status: s.questions ? "warn" : "fail", actual: `${s.questions} found` });

  if (hp.words >= 300) {
    const subs = hp.headings.filter(x => x.level === 2 || x.level === 3).length;
    if (subs >= 3) yes("subheadings", `${subs} subheadings on the homepage.`);
    else no("subheadings", `${hp.words} words on the homepage with ${subs || "no"} subheading${subs === 1 ? "" : "s"}.`, "At least 3 H2/H3 subheadings", { status: subs ? "warn" : "fail", actual: String(subs) });
  }

  if (english) {
    if (s.about) yes("about_page", "About page or section linked from the homepage.");
    else no("about_page", "The homepage has no link to an About page or section.", "A link to a page that says who runs the business");
  }
  const home = u => { try { const p = new URL(u).pathname; return p === "/" || p === ""; } catch { return true; } };
  const own = new Set((hp.links.internal || []).map(l => l.url.replace(/[?#].*$/, "").replace(/\/+$/, "")).filter(u => !home(u) && !UTILITY_PATH.test(new URL(u).pathname) && !NOT_A_SERVICE_PAGE.test(new URL(u).pathname) && !FILE_URL.test(u)));
  if (own.size >= 3) yes("service_pages", `${own.size} pages about what you offer are linked from the homepage.`);
  else no("service_pages", own.size ? `Only ${own.size} page${own.size === 1 ? "" : "s"} about what you offer ${own.size === 1 ? "is" : "are"} linked from the homepage.` : "The homepage links to no separate page for any service or product.", "At least 3 linked service or product pages", { status: own.size ? "warn" : "fail", actual: `${own.size} linked` });

  // Found on the homepage, only on another crawled page (half), or nowhere.
  const others = d.pages.filter(r => r.page?.signals && !r.isHome && r.status === 200);
  const find = (id, f, ok, missing, expected, x = {}) => {
    if (f(hp)) return yes(id, ok);
    const at = others.find(r => f(r.page));
    if (at) return no(id, `Found on ${at.final_url || at.url}, but not on the homepage.`, expected, { ...x, status: "warn", actual: "not on the homepage" });
    no(id, missing, expected, x);
  };
  find("prices_shown", p => p.conversion.pricing, "Prices, fees or a pricing page found.", "No price, fee, \"starting from\" amount or pricing page found.", "A price, a price range or a \"starting from\" amount");
  find("reviews_linked", p => p.signals.reviews, "A link to independent reviews (or a rating) was found.", "No link to reviews on Google or any other review site.", "A link to your reviews on a site you don't control", { data: { online } });

  const reachable = c.phones || c.whatsapp || s.phone_text;
  if (english && (local || reachable || s.map || s.address)) {
    find("location_shown", p => p.signals.address || p.signals.map || p.signals.area, "An address, map or service area was found.", "No address, map link or list of areas you serve.", "Your address, a map link, or the areas you serve");
    if (local || (!online && (s.map || s.address) && reachable)) find("opening_hours", p => p.signals.hours, "Opening hours found.", "No opening hours in the page text or structured data.", "Opening hours, as text");
  }
  if (c.phones || c.whatsapp) yes("tap_to_call", c.phones ? "Phone link found." : "WhatsApp link found.");
  else if (s.phone_text) no("tap_to_call", `The number ${s.phone_text} is shown as plain text.`, 'A link such as <a href="tel:+91…">', { actual: "not a link" });
}

// Who should put their qualifications on the site: people pick these by the person, and the advice can do harm.
const EXPERTS = [
  ["doctors", /^(Dentist|Physician\w*|IndividualPhysician|Medical(Clinic|Business|Organization)|Hospital|Dermatology|Pediatric|Gynecologic|Physiotherapy|Optometric|PlasticSurgery|Psychiatric)$/, /\b(dentists?|dental|doctors?|clinics?|hospitals?|physiotherap\w+|ayurved\w+|homoeo\w+|homeo\w+|dermatolog\w+|gyna?ecolog\w+|orthop(a)?edic\w*|surgeons?)\b/i],
  ["lawyers", /^(LegalService|Attorney|Notary)$/, /\b(lawyers?|advocates?|attorneys?|law firm)\b/i],
  ["accountants", /^AccountingService$/, /\b(chartered accountants?|ca firm)\b/i],
];
const NOT_AN_EXPERT = /\b(software|app|apps|platform|marketing|agency|equipment|suppliers?|manufacturers?|furniture|jobs?|college|directory|vet|veterinary|pets?|tools?|pharmac\w+|medicines?|products|stores?|shop|hotels?|courses?)\b/i;
const expertKind = p => {
  const said = [p.title, ...p.h1].join(" | ");
  return NOT_AN_EXPERT.test(said) ? null : EXPERTS.find(([, type, words]) => p.jsonld.types.some(t => type.test(t)) || words.test(said))?.[0] ?? null;
};
const LANG_CODE = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;
const FORM_LIMIT = 7;

/**
 * What an expert reviewer catches by reading: pages that are empty without JavaScript, leftover sample text, icons
 * and addresses that lead nowhere, facts that disagree, long forms, missing names. A check that doesn't apply to a
 * site (no form, no shop, no doctor) isn't reported.
 */
function qualityChecks(d, out, audit) {
  const hp = d.home.page, q = hp?.signals && hp.quality, now = new Date().getFullYear();
  const yes = (id, detected) => out.push(result(id, "pass", { evidence: { detected } }));
  const no = (id, detected, expected, x = {}) => out.push(result(id, x.status || "fail", { ...x, evidence: { detected, expected, actual: x.actual || "not found", source: "crawl" } }));

  // ── two extra requests: the other spelling of the address, and a page that can't exist
  const v = d.hostVariant;
  if (v) {
    if (!v.measured) out.push(na("host_variant", `${v.host} didn't give a clear answer.`));
    else if (v.state === "ok") yes("host_variant", `${v.host} and ${d.host} lead to the same website.`);
    else if (v.state === "both") {
      const canonical = hp?.canonical && sameSite(hp.canonical, d.host);
      const main = (() => { try { return canonical ? new URL(hp.canonical).hostname.toLowerCase() : d.host; } catch { return d.host; } })();
      no("host_variant", `${v.host} and ${d.host} both open the site, and neither sends visitors to the other.`, `One address that redirects to the other`, { status: canonical ? "warn" : "fail", credit: canonical ? 0.75 : 0.25, severity: "medium", data: { from: main === v.host ? d.host : v.host, to: main }, title: "Your site opens at two addresses (with and without www)", actual: "no redirect" });
    } else no("host_variant", v.state === "tls" ? `https://${v.host} shows a certificate warning instead of your website.` : `${v.host} doesn't open (${v.state === "dns" ? "the address doesn't exist" : "no answer"}).`, `${v.host} redirects to ${d.host}`,
      { actual: v.state === "tls" ? "certificate warning" : "doesn't open", severity: v.host.startsWith("www.") ? "low" : v.http_works ? "medium" : "high", status: v.host.startsWith("www.") ? "warn" : "fail" });
  }
  const m = d.missingPage;
  if (m) {
    if (!m.measured) out.push(na("soft_404", "The server didn't give a clear answer for a page that doesn't exist."));
    else if (m.ok) yes("soft_404", `A page that doesn't exist answers HTTP ${m.status}${m.noindex ? " with noindex" : ""}.`);
    else no("soft_404", m.redirected ? "A web address that doesn't exist sends visitors to another page instead of saying it's missing." : `A web address that doesn't exist answers "HTTP 200: fine" instead of "404: not found".`, "HTTP 404", { status: m.redirected ? "warn" : "fail", actual: m.redirected ? `redirects to ${m.final_url}` : "HTTP 200" });
  }

  const pages = d.pages.filter(r => r.page?.quality && r.status === 200 && !r.page.noindex);
  if (!hp || !q) { for (const id of ["readable_without_js", "placeholder_text", "link_text", "zoom_blocked"]) out.push(na(id, "Homepage not readable.")); }
  else {
    if (needsJs(hp)) no("readable_without_js", `We found ${hp.words ? `only ${hp.words} words` : "no text at all"} in your homepage's code. Anything else is added later by JavaScript, or isn't there.`, "Your main text in the page's own HTML", { actual: `${hp.words} words` });
    else yes("readable_without_js", `${hp.words} words are in the page's own HTML.`);

    if (hp.viewport) { // without a viewport tag there's a bigger problem, reported by its own check
      if (q.zoom_blocked) no("zoom_blocked", "The viewport tag stops visitors from zooming in on their phone.", "No user-scalable=no and no maximum-scale below 2", { actual: "zoom switched off" });
      else yes("zoom_blocked", "Visitors can zoom in.");
    }
    if (q.phone_mismatch) no("facts_match", `Your structured data gives the phone number ${q.phone_mismatch.code}, but the homepage shows ${q.phone_mismatch.shown.join(", ")}.`, "The same phone number in both places", { actual: `${q.phone_mismatch.code} isn't on the page` });
    else if (hp.jsonld.facts.telephone && (hp.conversion.phones || hp.signals.phone_text)) yes("facts_match", `${hp.jsonld.facts.telephone} is in the structured data and on the page.`);

    if (hp.jsonld.rating) {
      if (q.rating_shown) yes("rating_unsupported", `The rating ${hp.jsonld.rating.value} is shown on the page too.`);
      else no("rating_unsupported", `The page's code claims a rating of ${hp.jsonld.rating.value}${hp.jsonld.rating.count ? ` from ${hp.jsonld.rating.count} reviews` : ""}, but we couldn't find that rating in the page's text.`, "A rating visitors can see on the page, or no rating in the code", { status: "warn", actual: "not in the page text" });
    }
    if (q.social_empty.length) no("social_empty", `These icons don't open your page: ${q.social_empty.join(", ")}.`, "Each icon opens your own profile", { actual: q.social_empty.join(", "), status: hp.signals.profiles.length ? "warn" : "fail" });
    else if (hp.signals.profiles.length) yes("social_empty", "Every social link leads to a profile.");

    if (q.copyright_year && q.copyright_year <= now - 2) no("copyright_old", `The footer says © ${q.copyright_year}.`, `© ${now}`, { actual: String(q.copyright_year) });
    else if (q.copyright_year) yes("copyright_old", `© ${q.copyright_year}`);

    if (q.cart && hp.platform !== "Squarespace" && hp.words >= 50) { // every Squarespace site has a cart link, shop or not
      if (pages.some(r => r.page.quality.policies)) yes("store_policies", "A returns, refund or delivery page is linked.");
      else no("store_policies", "Your website has a cart, but we found no link about returns, refunds or delivery.", "Links to your returns and delivery terms", {});
    }
    const kind = (!hp.lang || /^en\b/i.test(hp.lang)) && hp.words >= 50 ? expertKind(hp) : null;
    if (kind) {
      const has = k => pages.some(r => r.page.quality.expert === k);
      if (has("credentials")) yes("expert_named", `The ${kind}' qualifications are on the website.`);
      else if (!audit && q.expert_page) yes("expert_named", `A page about the ${kind} is linked.`);
      else no("expert_named", has("name") ? `Your ${kind} are named, but we found no qualification or registration number.` : `We found no name or qualification of your ${kind}${audit ? " on the pages we read" : " on the homepage"}.`, "Name, qualification and registration number", { status: has("name") ? "warn" : "fail" });
    }
  }

  if (!pages.length) return;
  const at = r => ({ home: r.isHome });
  const blog = r => r.page.quality.article;
  if (q) out.push(pageCheck("placeholder_text", pages.filter(r => r.isHome || !blog(r)), (p, r) => (p.quality.sample.length ? { actual: `"${p.quality.sample.join('", "')}"`, ...at(r) } : null), { expected: "Only your own text", soften: false }));
  if (q) out.push(pageCheck("link_text", pages, (p, r) => (p.quality.vague_links.count >= 5 ? { actual: `${p.quality.vague_links.count} links say only "${p.quality.vague_links.examples[0].text}" or similar`, ...at(r) } : null), { expected: "Link text that says where the link goes" }));
  out.push(pageCheck("title_stuffed", pages.filter(r => r.page.title), (p, r) => {
    const n = {}; for (const w of p.title.toLowerCase().match(/[\p{L}\p{M}\p{N}]{4,}/gu) || []) n[w] = (n[w] || 0) + 1;
    const [word, times] = Object.entries(n).sort((a, b) => b[1] - a[1])[0] || [];
    return times >= 4 ? { actual: `"${word}" ${times} times: ${p.title.slice(0, 120)}`, ...at(r) } : null;
  }, { expected: "Each word once or twice in a title" }));
  const marked = pages.filter(r => r.page.jsonld.types.length && r.page.jsonld.blocks); // a page with only broken markup is reported by the schema check
  if (marked.length) out.push(pageCheck("schema_errors", marked, (p, r) => (p.jsonld.errors.length ? { actual: p.jsonld.errors[0], ...at(r) } : null), { expected: "Valid JSON in every structured data block" }));
  const forms = pages.filter(r => r.page.quality.form_fields >= 2);
  if (forms.length) out.push(pageCheck("form_long", forms, (p, r) => (p.quality.form_fields > FORM_LIMIT ? { actual: `${p.quality.form_fields} questions in one form`, ...at(r) } : null), { expected: `${FORM_LIMIT} questions or fewer`, severityFor: items => (items.some(i => parseInt(i.actual, 10) > 10) ? "medium" : "low") }));
  const multi = pages.filter(r => r.page.quality.hreflangs.length);
  if (multi.length) out.push(pageCheck("hreflang", multi, (p, r) => {
    const bad = p.quality.hreflangs.find(h => !LANG_CODE.test(h.lang) || /-(uk|eu|en)$/i.test(h.lang));
    if (bad) return { actual: `"${bad.lang}" isn't a valid language or country code`, ...at(r) };
    const self = u => String(u || "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");
    const mine = [r.final_url, p.canonical].filter(Boolean).map(self);
    return p.quality.hreflangs.some(h => mine.includes(self(h.url))) ? null : { actual: "the page doesn't list itself among its language versions", ...at(r) };
  }, { expected: "Valid codes, and every version lists itself and the others" }));
  if (!audit) return;
  const posts = pages.filter(blog);
  if (posts.length) out.push(pageCheck("article_author", posts, p => {
    const missing = [(!p.quality.author || /^(admin|administrator|user|root)$/i.test(p.quality.author)) && "no author's name", !p.quality.dated && "no date"].filter(Boolean);
    return missing.length ? { actual: missing.join(", ") } : null;
  }, { expected: "A named author and a date on every article" }));
  const products = pages.filter(r => !r.isHome && /\/(product|products|p|shop)\/[^/]+\/?$/i.test(new URL(r.final_url).pathname) && (r.page.quality.cart || r.page.jsonld.offer));
  if (products.length) out.push(pageCheck("product_schema", products, p => {
    const o = p.jsonld.offer;
    return o?.price && o.availability ? null : { actual: !o ? "no product data in the page's code" : !o.price ? "no price in the product data" : "doesn't say whether it's in stock" };
  }, { expected: "Product data with price and availability" }));
}

/** Opportunity findings from provider modules (never scored into health). */
/** The rules in an X-Robots-Tag header that apply to Bing ("googlebot: noarchive" doesn't). */
function bingRules(header) {
  let agent = null;
  return String(header || "").toLowerCase().split(",").filter(part => {
    const m = part.match(/^\s*([a-z][\w-]*)\s*:/);
    if (m && !/^(max-|unavailable_after)/.test(m[1])) agent = m[1];
    return !agent || agent === "bingbot";
  }).map(p => p.replace(/^\s*bingbot\s*:/, "")).join(",");
}

/** Basics search engines and assistants document themselves: is the site in the index, and can they read, follow and show it? */
function reachChecks(d, out, audit) {
  const hp = d.home.page;
  const yes = (id, detected) => out.push(result(id, "pass", { evidence: { detected } }));
  const no = (id, detected, expected, x = {}) => out.push(result(id, x.status || "fail", { ...x, evidence: { detected, expected, actual: x.actual || "not found", source: x.source || "crawl" } }));

  const seen = audit ? d.googleIndex || [] : [];
  if (seen.length) {
    const home = p => p.url === (d.homeUrl || d.home.final_url);
    // Google keeping the homepage under the site's other spelling (www or not) is still the homepage.
    const root = u => { try { return sameSite(u, d.host) && new URL(u).pathname === "/"; } catch { return false; } };
    const inGoogle = p => p.verdict === "PASS" || p.verdict === "PARTIAL" || (home(p) && !!p.google_canonical && root(p.google_canonical));
    const missing = seen.filter(p => !inGoogle(p)), homeOut = missing.some(home);
    if (!missing.length) yes("google_index", `Google has all ${seen.length} main page${seen.length === 1 ? "" : "s"} we asked about.`);
    else no("google_index", `Google doesn't have ${missing.length} of the ${seen.length} main pages we asked about${homeOut ? ", including your homepage" : ""}.`, "Every main page is in Google's index",
      { actual: missing[0].state || "not indexed", severity: homeOut ? "critical" : "medium", status: homeOut || missing.length > seen.length / 2 ? "fail" : "warn", credit: homeOut ? 0 : 1 - missing.length / seen.length,
        title: homeOut ? "Your homepage isn't in Google" : undefined, items: missing.map(p => ({ url: p.url, actual: p.state || "not indexed" })), source: "your Google Search Console" });
  }

  if (!hp) out.push(na("bing_copilot", "Homepage not readable."), na("favicon", "Homepage not readable."));
  else {
    const rules = `${hp.robots_bing || ""},${bingRules(d.home.headers?.["x-robots-tag"])}`;
    const found = ["noindex", "noarchive", "nocache"].find(r => new RegExp(`\\b${r}\\b`).test(rules));
    if (found === "noindex" && hp.noindex) out.push(na("bing_copilot", "The homepage is hidden from every search engine; see that problem first."));
    else if (found) no("bing_copilot", `The homepage carries the rule "${found}": ${found === "nocache" ? "Copilot may use only its address, title and short description" : found === "noarchive" ? "Bing says its content isn't used in Copilot's answers" : "Bing leaves the page out, and so does Copilot"}.`, "No noindex, noarchive or nocache rule for Bing",
      { actual: found, status: found === "nocache" ? "warn" : "fail", severity: found === "noindex" ? "high" : undefined, data: { rule: found } });
    else yes("bing_copilot", "No rule stops Bing or Copilot from using the homepage.");

    if (hp.icon) yes("favicon", "The homepage names a site icon.");
    else if (d.favicon?.found) yes("favicon", "A site icon answers at /favicon.ico.");
    else if (d.favicon?.measured) no("favicon", "The homepage names no icon, and there is none at /favicon.ico.", 'A <link rel="icon"> on the homepage');
    else out.push(na("favicon", "The icon file didn't give a clear answer."));
  }

  const pages = d.pages.filter(r => r.page && r.status === 200 && !r.page.noindex);
  if (pages.length) {
    out.push(pageCheck("script_links", pages, p => {
      const hidden = (p.js_links || []).filter(u => !UTILITY_PATH.test(new URL(u).pathname));
      return hidden.length ? { actual: `${hidden.length} page${hidden.length === 1 ? "" : "s"} only a click can open: ${hidden.slice(0, 3).map(u => new URL(u).pathname).join(", ")}`, targets: hidden } : null;
    }, { expected: 'Every page is reachable through an <a href="..."> link' }));
    out.push(pageCheck("page_too_big", pages, p => (p.bytes > GOOGLE_HTML_LIMIT ? { actual: "more than 2 MB of HTML" } : null), { expected: "Under 2 MB of HTML; Google reads no further" }));
  }

  const sm = d.sitemap, lm = sm?.valid && sm.lastmod;
  if (lm && lm.total) {
    if (lm.dated < lm.total / 2) no("sitemap_dates", `${lm.total - lm.dated} of ${lm.total} addresses in your sitemap don't say when the page last changed.`, "A <lastmod> date for every page", { actual: `${lm.dated} dated`, credit: lm.dated / lm.total });
    else yes("sitemap_dates", `${lm.dated} of ${lm.total} addresses in the sitemap carry a date.`);
  }
}
const GOOGLE_HTML_LIMIT = 2 * 1024 * 1024;

function opportunityChecks(d, out) {
  // Ideas for the text itself. The research behind them is early, so they never change the score.
  const read = (d.pages || []).filter(r => r.page?.quality && r.status === 200 && !r.page.noindex);
  const slow = read.flatMap(r => (r.page.quality.long_answers || []).map(q => ({ url: r.final_url, question: q.q, actual: `"${q.q}": the first paragraph has ${q.words} words` })));
  if (slow.length) out.push(result("answers_short", "warn", { items: slow.slice(0, 20), evidence: { detected: `${slow.length} question${slow.length === 1 ? "" : "s"} on your pages ${slow.length === 1 ? "starts" : "start"} with a long paragraph instead of a short answer.`, expected: "The answer in the first one or two sentences", source: "crawl" } }));
  // A link that's on the homepage too is part of the menu or footer, not a source.
  const common = new Set((d.home?.page?.links?.external || []).map(l => l.url));
  const bare = read.filter(r => !r.isHome && r.page.quality.article && r.page.words >= 150 && r.page.quality.figures === 0 && !(r.page.links?.external || []).some(l => !common.has(l.url)));
  if (bare.length) out.push(result("facts_backed", "warn", { items: bare.slice(0, 20).map(r => ({ url: r.final_url, actual: "no figure and no source" })), evidence: { detected: `${bare.length} article${bare.length === 1 ? " has" : "s have"} no figure and no link to a source.`, expected: "Real figures, and a link to the source of outside facts", source: "crawl" } }));
  const kw = d.modules?.keywords;
  if (kw?.status === "ok") {
    const striking = (kw.data.ranked || []).filter(k => k.position >= 11 && k.position <= 20).sort((a, b) => (b.volume || 0) - (a.volume || 0));
    if (striking.length) out.push(result("kw_striking", "warn", { items: striking.slice(0, 20).map(k => ({ url: k.url, keyword: k.keyword, actual: `"${k.keyword}" at #${k.position} (${k.volume ?? "?"} searches/mo)` })), evidence: { detected: `${striking.length} keywords rank 11–20.`, source: kw.source } }));
    const ranked = new Set((kw.data.ranked || []).map(k => k.keyword.toLowerCase()));
    const gaps = (kw.data.ideas || []).filter(k => !ranked.has(k.keyword.toLowerCase()) && (k.volume || 0) > 0).sort((a, b) => b.volume - a.volume);
    if (gaps.length) out.push(result("kw_gap", "warn", { items: gaps.slice(0, 20).map(k => ({ keyword: k.keyword, actual: `"${k.keyword}": ${k.volume} searches/mo${k.difficulty != null ? `, difficulty ${k.difficulty}` : ""}${k.intent ? `, ${k.intent}` : ""}` })), evidence: { detected: `${gaps.length} related keywords with search demand where you don't rank.`, source: kw.source } }));
  }
  const comp = d.modules?.competitors;
  if (comp?.status === "ok" && comp.data.sites?.length) {
    const mine = new Map((comp.data.self?.checks || []).map(c => [c.id, c.status]));
    const gaps = [];
    for (const [id, label] of Object.entries(comp.data.labels || {})) {
      if (mine.get(id) !== "fail" || !CHECKS[id]?.weight) continue; // unscored checks aren't a reason to copy anyone
      const passing = comp.data.sites.filter(s => s.checks?.find(c => c.id === id)?.status === "pass").map(s => s.host);
      if (passing.length && passing.length >= comp.data.sites.length / 2) gaps.push({ actual: `${CHECKS[id].pass || label}: ${passing.join(" and ")} ${passing.length === 1 ? "passes" : "pass"} this check, you don't yet.`, check: id });
    }
    if (gaps.length) out.push(result("competitor_gap", "warn", { items: gaps, evidence: { detected: `${gaps.length} ${gaps.length === 1 ? "basic" : "basics"} most of the competitors you track have and you don't.`, source: "HeyRanks scans of competitor homepages" } }));
  }
  const vis = d.modules?.ai_visibility;
  if (vis?.status === "ok" || vis?.status === "partial") {
    const missed = (vis.data.questions || []).filter(q => !q.brand_question && q.answered && q.mentions === 0);
    if (missed.length) out.push(result("ai_visibility_gap", "warn", { items: missed.slice(0, 20).map(q => ({ actual: `"${q.question}": not mentioned by ${q.answered} assistant${q.answered === 1 ? "" : "s"}${q.competitors_mentioned?.length ? `; competitors named: ${q.competitors_mentioned.join(", ")}` : ""}` })),
      evidence: { detected: `Not mentioned for ${missed.length} of ${(vis.data.questions || []).filter(q => !q.brand_question).length} questions.`, source: (vis.data.providers || []).map(p => `${p.label} (${p.model})`).join(", ") } }));
  }
  const advice = d.modules?.ai_advice?.status === "ok" ? d.modules.ai_advice.data : null;
  if (advice?.facts_text && (advice.namesake || advice.wrong_facts.length || advice.missing_facts.length)) {
    const w = advice.wrong_facts, m = advice.missing_facts, other = advice.namesake;
    out.push(result("ai_facts", "warn", { title: other ? "Help AI tell you apart from another website" : w.length ? "Correct what AI gets wrong about you" : "Add the facts AI couldn't find",
      items: [...(other ? [{ actual: `Asked about you by name, AI described ${other} instead of your website.` }] : []), ...w.map(x => ({ actual: `AI said "${x.ai_said}". Your website says "${x.site_says}" (${x.url}).${x.in_code ? " The old text is still in your homepage's hidden code (JSON-LD description), where AI reads it: change it there too." : ""}` })), ...m.map(x => ({ actual: `AI couldn't tell customers: ${x.fact}.` }))],
      evidence: { detected: [other && `AI described ${other} instead of you`, w.length && `AI got ${w.length} ${w.length === 1 ? "fact" : "facts"} wrong`, m.length && `${w.length ? "and " : "AI "}couldn't find ${m.length}${w.length ? " more" : m.length === 1 ? " fact" : " facts"}`].filter(Boolean).join(w.length && m.length && !other ? " " : ", ") + ".", source: d.modules.ai_web?.source || "Claude" },
      data: { text: advice.facts_text, ...(other && { namesake: other }) } }));
  }
  for (const o of advice?.outreach || []) out.push(result("ai_outreach", "warn", { subject: o.host, title: `Ask ${o.host} to list you`,
    evidence: { detected: `AI read ${o.host} to answer your customers' question.`, source: d.modules.ai_web?.source || "Claude" },
    data: { url: o.url, why: o.why, text: `Subject: ${o.subject}\n\n${o.message}` } }));
  const gbp = d.modules?.gbp;
  if (gbp?.status === "ok") {
    const gaps = (gbp.data.checks || []).filter(c => !c.ok);
    if (gaps.length) out.push(result("gbp_gaps", "warn", { items: gaps.map(c => ({ actual: `${c.label}: ${c.actual}`, fix: c.fix, check: c.id })),
      evidence: { detected: `${gaps.length} of ${gbp.data.checks.length} profile checks need work (profile score ${gbp.data.score}/100).`, source: `${gbp.source}${gbp.data.place?.name ? ` · ${gbp.data.place.name}` : ""}` } }));
  }
}

// ─── scoring ──────────────────────────────────────────────────────────────────

/** All check results for a scan ("scan") or a full audit ("audit"). */
export function runChecks(d, kind = "scan") {
  const audit = kind === "audit";
  const out = [];
  securityChecks(d, out); emailChecks(d, out); domainChecks(d, out); technicalChecks(d, out, audit);
  onpageChecks(d, out); contentChecks(d, out, audit); aiChecks(d, out); performanceChecks(d, out, audit);
  uxChecks(d, out); conversionChecks(d, out); clarityChecks(d, out); qualityChecks(d, out, audit); reachChecks(d, out, audit);
  if (audit) opportunityChecks(d, out);
  // Fixes that are server settings get code for the site's own host (vercel.json, _headers, .htaccess...).
  const hosting = d.hosting !== undefined ? d.hosting : detectHosting(d.home?.headers), builder = d.home?.page?.platform || null;
  for (const c of out) if (HOST_CODE.has(c.id) && c.status !== "pass" && c.status !== "na") {
    c.data = { ...c.data, hosting, builder };
    if (c.id === "csp") c.data.script_hosts = (d.home.page?.third_party_hosts || []).slice(0, 12);
  }
  return out.filter(c => audit || !AUDIT_ONLY.has(c.id));
}
const HOST_CODE = new Set(["https", "http_redirect", "hsts", "x_frame", "x_cto", "csp", "host_variant"]);

/**
 * Shortens a too-long title by dropping its middle parts ("Topic | Detail | Brand" → "Topic | Brand"). The brand is
 * the part most of the site's titles share. Returns null when there's no clean shorter version (the AI suggestions
 * cover those).
 */
export function titleShortener(titles, siteName) {
  const split = t => t.split(/\s+[|–—]\s+|\s+-\s+/).map(s => s.trim()).filter(Boolean);
  const seen = new Map();
  for (const t of titles) for (const s of new Set(split(t).map(x => x.toLowerCase()))) seen.set(s, (seen.get(s) || 0) + 1);
  const common = [...seen].filter(([, n]) => titles.length >= 3 && n >= titles.length * 0.4).sort((a, b) => b[1] - a[1])[0]?.[0];
  const brand = common || (siteName ? siteName.toLowerCase() : null);
  return (title, home = false) => {
    const parts = split(title), b = parts.find(s => s.toLowerCase() === brand) || null;
    const topic = parts.filter(s => s !== b);
    if (!topic.length) return null;
    const withBrand = b ? `${topic[0]} | ${b}` : topic[0];
    const pick = withBrand.length <= TITLE_MAX ? withBrand : !home && topic[0].length <= TITLE_MAX ? topic[0] : null;
    return pick && pick !== title && pick.length >= 10 ? pick : null;
  };
}

/** Category scores, overall score, coverage, confidence and alerts from check results. */
export function scoreChecks(checks) {
  const categories = {};
  for (const [id, cat] of Object.entries(CATEGORIES)) {
    if (!cat.weight) continue;
    const own = checks.filter(c => c.category === id && c.weight > 0);
    const measured = own.filter(c => c.status !== "na");
    const possible = measured.reduce((a, c) => a + c.weight, 0);
    const earned = measured.reduce((a, c) => a + c.weight * c.credit, 0);
    const total = own.reduce((a, c) => a + c.weight, 0);
    categories[id] = {
      id, label: cat.label, weight: cat.weight,
      score: possible ? Math.round((earned / possible) * 100) : null,
      earned: Math.round(earned * 10) / 10, possible,
      coverage: total ? Math.round((possible / total) * 100) : 0,
      checks: own.length, measured: measured.length,
      passed: measured.filter(c => c.status === "pass").length,
    };
  }
  const scored = Object.values(categories).filter(c => c.score !== null);
  const wsum = scored.reduce((a, c) => a + c.weight, 0);
  let overall = wsum ? Math.round(scored.reduce((a, c) => a + c.score * c.weight, 0) / wsum) : 0;

  const problems = checks.filter(c => c.status === "fail" || c.status === "warn");
  const critical = problems.filter(c => c.severity === "critical");
  let capped = null;
  if (critical.length && overall > CRITICAL_CAP) { capped = { from: overall, to: CRITICAL_CAP, because: critical.map(c => c.title) }; overall = CRITICAL_CAP; }

  const applicable = checks.filter(c => c.weight > 0 && CATEGORIES[c.category]?.weight);
  const measuredW = applicable.filter(c => c.status !== "na").reduce((a, c) => a + c.weight, 0);
  const totalW = applicable.reduce((a, c) => a + c.weight, 0);
  const coverage = totalW ? Math.round((measuredW / totalW) * 100) : 0;

  const counts = Object.fromEntries(SEVERITIES.map(s => [s, 0]));
  let opportunities = 0;
  for (const c of problems) { if (CHECKS[c.finding_id || c.id]?.opportunity) opportunities++; else counts[c.severity]++; }

  return {
    score_version: SCORE_VERSION, overall, capped, coverage,
    confidence: coverage >= 85 ? "high" : coverage >= 60 ? "medium" : "low",
    categories, counts, opportunities,
    alerts: problems.filter(c => c.severity === "critical" || c.category === "domain").map(c => ({ id: c.finding_id || c.id, severity: c.severity, title: c.title, detected: c.evidence?.detected || "" })),
  };
}

const MIN_FIXES_PER_MONTH = 3;

/**
 * The 6-month path on the dashboard: today's open problems fixed in priority order (most severe, then most
 * points first), a few per month, with the overall score these same checks give once each month's fixes are
 * live. A plan scored by the real method, not a forecast: it says nothing about how fast fixes get made.
 * Returns [{ month: 0, score, fixes: [] }, { month: 1, score, fixes: [titles] }, …]; it ends early when
 * nothing is left to fix.
 */
export function improvementPath(checks, months = 6) {
  const open = checks
    .filter(c => (c.status === "fail" || c.status === "warn") && c.weight > 0 && CATEGORIES[c.category]?.weight)
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.weight * (1 - b.credit) - a.weight * (1 - a.credit));
  const steps = [{ month: 0, score: scoreChecks(checks).overall, fixes: [] }];
  const fixed = new Set();
  for (let m = 1, i = 0; m <= months && i < open.length; m++) {
    const batch = open.slice(i, i + Math.max(MIN_FIXES_PER_MONTH, Math.ceil((open.length - i) / (months - m + 1))));
    i += batch.length;
    batch.forEach(c => fixed.add(c));
    const score = scoreChecks(checks.map(c => (fixed.has(c) ? { ...c, status: "pass", credit: 1 } : c))).overall;
    steps.push({ month: m, score, fixes: batch.map(c => c.title) });
  }
  return steps;
}

/** Problems (fail/warn) as findings, sorted most severe first. fingerprint is stable across audits. */
export function toFindings(checks) {
  return checks.filter(c => c.status === "fail" || c.status === "warn").map(c => {
    const checkId = c.finding_id || c.id;
    return {
      fingerprint: `${checkId}${c.subject ? `|${c.subject}` : ""}`,
      check_id: checkId, category: c.category, severity: c.severity, title: c.title, subject: c.subject,
      status: c.status, weight: c.weight, credit: c.credit,
      evidence: c.evidence, items: c.items, data: c.data,
    };
  }).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.weight * (1 - b.credit) - a.weight * (1 - a.credit));
}

const SEVERITY_W = { critical: 20, high: 15, medium: 10, low: 5, info: 1 };
/** The {id,label,w,fix} issue list the scans table, period reports and emails already understand. */
export function legacyIssues(findings) {
  return findings.filter(f => f.severity !== "info").map(f => ({
    id: f.check_id, label: f.title, w: SEVERITY_W[f.severity], severity: f.severity, category: f.category,
    fix: [f.evidence?.detected, CHECKS[f.check_id]?.impact].filter(Boolean).join(" ").slice(0, 400),
  }));
}
export const passedLabels = checks => checks.filter(c => c.status === "pass" && CHECKS[c.id]?.pass).map(c => CHECKS[c.id].pass);

// ─── roadmap & diffs ──────────────────────────────────────────────────────────

const OUTCOMES = {
  technical: "Search engines and visitors reach the right pages.",
  security: "A safer website, with fewer ways to misuse it.",
  email: "Email from your domain is authenticated: harder to spoof, less likely to land in spam.",
  domain: "No risk of your website and email going offline.",
  onpage: "Pages that search engines, AI assistants and visitors understand faster.",
  content: "Pages that answer searchers' questions more fully.",
  performance: "Faster loading on mobile.",
  ai: "AI crawlers can read and correctly understand your business.",
  ux: "More visitors can use your pages comfortably.",
  conversion: "More visitors turn into enquiries.",
  keywords: "Better positions for searches with measured demand.",
  competitors: "Fewer reasons for search engines to prefer competitors.",
  ai_visibility: "More chances to be recommended by AI assistants.",
};
// ─── the 26-week plan ─────────────────────────────────────────────────────────
// The 180-Day Pass is 26 weekly reports, so the plan covers 26 weeks in six stages. Every weekly audit rebuilds it
// from what is still open: fixed problems drop out, and open tasks from earlier stages come first in "this week".
export const PLAN_WEEKS = 26;
export const PLAN_STAGES = [
  { weeks: [1, 2], theme: "Fix what stops search engines and AI reading or trusting your site", why: "Nothing else counts until every page can be found, opened and read, safely and quickly." },
  { weeks: [3, 5], theme: "Titles, headings and page text", why: "These are the words Google shows in results and AI assistants quote." },
  { weeks: [6, 9], theme: "Tell AI exactly who you are", why: "Assistants recommend businesses whose name, services, place, contact details and reviews they can read and check." },
  { weeks: [10, 17], theme: "Answer your customers' questions, one a week", why: "AI assistants answer questions. A clear page or paragraph for each question your customers ask gives them something to quote." },
  { weeks: [18, 23], theme: "Get mentioned on other websites", why: "Assistants recommend the businesses other websites mention too: reviews, directories, trade and local sites." },
  { weeks: [24, 26], theme: "Speed, the smaller fixes, and measure", why: "Finish what's left, then compare your score and AI answers with your first week." },
];

/** The order the audit puts its fixes in: the analyst's priorities, then the plan. Map(fingerprint -> position). */
export function priorityRank(summary) {
  const rank = new Map(), add = fp => { if (fp && !rank.has(fp)) rank.set(fp, rank.size); };
  for (const p of summary?.top_priorities || []) add(p.fingerprint);
  for (const w of summary?.roadmap || []) for (const t of w.tasks) add(t.fingerprint);
  return rank;
}

export const ADVICE_CHECKS = ["ai_facts", "ai_outreach"];
/** Whether an advice task marked done at `at` stays done: a sent message always, the facts text until AI is asked again. */
export const adviceDone = (fingerprint, at, askedAt) => fingerprint.startsWith("ai_outreach") || !(at < askedAt);
/** This month's 3 tasks from an ordered list: one website fix, the facts text and one message to another website. */
export function monthTasks(tasks, n = 3) {
  const picks = [tasks.find(t => !ADVICE_CHECKS.includes(t.check_id)), ...ADVICE_CHECKS.map(id => tasks.find(t => t.check_id === id))];
  return [...new Set([...picks.filter(Boolean), ...tasks])].slice(0, n);
}

/** A slow main image and a slow phone score are one job for one person, so a list shows them as one fix. */
export function mergeSpeed(list) {
  const slow = list.find(f => f.check_id === "perf_score"), lcp = slow && list.find(f => f.check_id === "lcp");
  if (!lcp) return list;
  const both = { ...slow, evidence: { ...slow.evidence, detected: [slow.evidence?.detected, lcp.evidence?.detected].filter(Boolean).join(" ") }, steps: [...new Set([...(lcp.steps || []), ...(slow.steps || [])])] };
  return list.filter(f => f !== lcp).map(f => (f === slow ? both : f));
}

/** Which stage (0-5) of the plan a finding belongs to. */
// Low on their own, but they decide which address search engines and AI read, so they go first.
const FIRST = new Set(["host_variant", "https", "http_redirect"]);
export function planStage(f) {
  const c = f.category, s = f.severity;
  if (FIRST.has(f.check_id) || s === "critical" || (["technical", "security", "email", "domain", "performance"].includes(c) && (s === "high" || s === "medium"))) return 0;
  if (c === "onpage" || c === "content") return 1;
  if (c === "ai" || c === "local" || c === "ai_visibility" || c === "conversion") return 2;
  if (c === "keywords") return 3;
  if (c === "backlinks" || c === "competitors") return 4;
  return 5;
}
/** @deprecated name kept for callers: the stage number, 0-5. */
export const roadmapWeek = planStage;

// Off-site work no crawl can measure. It is advice, so it has no tick box and no "fixed" state.
const HABITS = [
  ["Ask every happy customer for a Google review", "Send your Google review link after each job, and reply to every review, good or bad.", "Every week"],
  ["Same name, address and phone everywhere", "Check the main directories for your trade and city list you with exactly the details on your website.", "Once, then when something changes"],
  ["Get mentioned on one other website a month", "A supplier, trade association, local news site or partner page that mentions you and links to your website.", "Once a month"],
  ["Describe yourself the same way everywhere", "Make your Google, LinkedIn and social profiles say what you do, for whom and where in the same words as your homepage.", "Once, then when something changes"],
];

/** The week of the plan (1-26) for day `day` of the customer's pass; back-to-back passes start the plan again. */
export const planWeek = day => ((Math.max(1, Math.ceil((day || 1) / 7)) - 1) % PLAN_WEEKS) + 1;

/**
 * The 26-week plan, built from this audit's findings and the AI content suggestions. `present(f)` attaches catalogue
 * text; `week` is where the customer is in their pass (stages before it are "past", their open tasks carry over).
 */
export function buildRoadmap(findings, present, { week = 1, content = null } = {}) {
  const stages = PLAN_STAGES.map(() => []);
  for (const f of findings) {
    if (f.severity === "info" && !CHECKS[f.check_id]?.opportunity) continue;
    stages[planStage(f)].push(f);
  }
  const fromFinding = f => {
    const p = present(f);
    return {
      kind: "fix", fingerprint: f.fingerprint, finding_id: f.id, category: f.category, priority: f.severity,
      title: f.title, outcome: OUTCOMES[f.category] || "", action: p.steps[0] || "",
      affected: (f.items || []).map(x => x.url).filter(Boolean).slice(0, 5), affected_count: (f.items || []).filter(x => x.url).length,
      instructions: p.steps, time: p.time, verify: p.verify,
    };
  };
  // Stage 4: one piece of writing a week, from the content suggestions.
  const writing = [];
  if (content) {
    for (const x of content.article_ideas || []) writing.push({ kind: "write", title: `Write: ${x.title}`, action: `A page or article that answers "${x.target_query}".`, outcome: x.why || "", time: "2–4 hours", affected: [] });
    for (const x of content.content_improvements || []) writing.push({ kind: "write", title: pathOnly(x.url) === "/" ? "Improve your homepage" : `Improve ${pathOnly(x.url)}`, action: x.suggestion, outcome: "", time: "1–2 hours", affected: [x.url] });
    const words = (content.words_to_add || []).filter(w => !w.added);
    if (words.length) writing.unshift({ kind: "write", title: `Add ${words.length === 1 ? "1 sentence that answers" : `${words.length} sentences that answer`} what customers ask`, action: "Copy them from \"Words to add to your website\" in the AI search visibility section, and change the wording until it sounds like you.", outcome: "", time: "30 minutes", affected: [] });
  }
  // Without the content suggestions (no AI this time), the step still has its weekly job.
  if (!writing.length) writing.push({ kind: "write", title: "Answer one customer question a week", action: "Pick a question customers ask before they buy (price, how long it takes, which option suits them) and answer it in the first two sentences of a page or a section of your website.", outcome: "", time: "1–2 hours a week", affected: [] });
  const LIMIT = [8, 10, 8, 8, 8, 8];
  return PLAN_STAGES.map((st, i) => {
    const fixes = stages[i].map(fromFinding);
    const extra = i === 3 ? writing : i === 4 ? HABITS.map(([title, action, time]) => ({ kind: "habit", title, action, outcome: "", time, affected: [] })) : [];
    const tasks = [...fixes, ...extra];
    return {
      stage: i + 1, week: st.weeks[0], weeks: st.weeks, theme: st.theme, why: st.why,
      status: week > st.weeks[1] ? "past" : week >= st.weeks[0] ? "current" : "upcoming",
      tasks: tasks.slice(0, LIMIT[i]), more: Math.max(0, tasks.length - LIMIT[i]),
    };
  });
}
const pathOnly = u => { try { return new URL(u).pathname; } catch { return u; } };

/**
 * New / resolved / persisting fingerprints between two audits. A problem found by a check the previous audit didn't
 * have yet (previousVersion = its score version) isn't "new": the website didn't change, we started looking.
 */
export function diffFindings(current, previous, previousVersion = SCORE_VERSION) {
  const prev = new Map((previous || []).map(f => [f.fingerprint, f]));
  const cur = new Map(current.map(f => [f.fingerprint, f]));
  return {
    new: current.filter(f => !prev.has(f.fingerprint) && !(CHECKS[f.check_id]?.since > previousVersion)).map(f => ({ fingerprint: f.fingerprint, title: f.title, severity: f.severity })),
    // Advice from the monthly AI check changes with AI's answers: gone doesn't mean fixed.
    resolved: [...prev.values()].filter(f => !cur.has(f.fingerprint) && !ADVICE_CHECKS.includes(f.check_id || f.fingerprint.split("|")[0])).map(f => ({ fingerprint: f.fingerprint, title: f.title, severity: f.severity })),
    persisting: current.filter(f => prev.has(f.fingerprint)).length,
  };
}
