/**
 * The check catalogue: what every HeyRanks check means and how to fix it. Findings in the database
 * store only what was measured (evidence, affected URLs); this text is attached when a report is read,
 * so wording fixes apply to old reports too.
 *
 * Each check: category, weight (points inside its category), severity (default; a check can raise or
 * lower it from evidence), scope ("site" | "page"), title, pass (label when it passes), why, impact,
 * steps(ctx), code(ctx) (optional), time, expertise, verify(ctx), refs. needs_text (optional): the check reads the
 * page's wording, so it's "not measured" when the homepage has almost no text. since (optional): the score version
 * that added the check, so an audit doesn't call it a new problem the first time it runs. conditional (optional): the
 * check is only reported for sites it applies to.
 * ctx = { host, org, origin, f: the finding (evidence, items, data) }.
 */

import { evidenceFor } from "./evidence.js";

export const SEVERITIES = ["critical", "high", "medium", "low", "info"];
export const SEVERITY_RANK = Object.fromEntries(SEVERITIES.map((s, i) => [s, i]));

/** Health categories (weights add up to 100; changing one needs a new SCORE_VERSION in analysis.js) and market-intelligence categories (scored separately). */
export const CATEGORIES = {
  technical:     { label: "Technical SEO",        weight: 15 },
  onpage:        { label: "On-Page SEO",          weight: 10 },
  content:       { label: "Content Quality",      weight: 10 },
  performance:   { label: "Performance",          weight: 15 },
  ai:            { label: "AI Technical Readiness", weight: 20 },
  security:      { label: "Security",             weight: 8 },
  email:         { label: "Email Security",       weight: 7 },
  ux:            { label: "User Experience",      weight: 5 },
  conversion:    { label: "Conversion Readiness", weight: 10 },
  domain:        { label: "Domain",               weight: 0 },
  keywords:      { label: "Keyword Opportunity",  weight: 0, market: true },
  competitors:   { label: "Competitors",          weight: 0, market: true },
  backlinks:     { label: "Backlink Profile",     weight: 0, market: true },
  ai_visibility: { label: "AI Search Visibility", weight: 0, market: true },
  local:         { label: "Google Business Profile", weight: 0, market: true },
};

const G = "https://developers.google.com/search/docs";
const MDN = "https://developer.mozilla.org/en-US/docs/Web";
const ref = (label, url) => ({ label, url });

// ─── code for the site's own host ──────────────────────────────────────────────
// Server settings (headers, redirects) are written differently on every host. Findings carry data.hosting (from the
// homepage's response headers) and data.builder (Wix, Shopify...), so the fix shows the code that host needs.
const BUILDERS = new Set(["Shopify", "Wix", "Squarespace", "Webflow", "Framer", "Blogger"]);
/** The heading that skips a level on most affected pages (a shared header or footer), or null. */
function sharedSkip(f) {
  const n = new Map();
  for (const i of f?.items || []) if (i.skip) { const k = JSON.stringify(i.skip); n.set(k, (n.get(k) || 0) + 1); }
  const [k, count] = [...n].sort((a, b) => b[1] - a[1])[0] || [];
  return k && count >= 3 && count >= (f.items.length * 0.6) ? { ...JSON.parse(k), n: f.data?.affected && count === f.items.length ? f.data.affected : count } : null;
}
const pathOf = u => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
function headerCode(c, pairs) {
  const host = c.f?.data?.hosting, builder = c.f?.data?.builder;
  const vercel = `// vercel.json (in your project's root folder), then redeploy\n${JSON.stringify({ headers: [{ source: "/(.*)", headers: pairs.map(([key, value]) => ({ key, value })) }] }, null, 2)}`;
  const netlify = `# _headers (in the folder Netlify publishes)\n/*\n${pairs.map(([k, v]) => `  ${k}: ${v}`).join("\n")}`;
  const cloudflare = `# Cloudflare dashboard → your domain → Rules → Transform Rules → Modify Response Header\n# Create a rule for all incoming requests, then "Set static" for each header:\n${pairs.map(([k, v]) => `#   ${k} = ${v}`).join("\n")}`;
  const nginx = `# Nginx (inside the server { } block for your site), then reload Nginx\n${pairs.map(([k, v]) => `add_header ${k} ${JSON.stringify(v)} always;`).join("\n")}`;
  const apache = `# Apache or LiteSpeed (.htaccess in your website's root folder)\n<IfModule mod_headers.c>\n${pairs.map(([k, v]) => `  Header always set ${k} ${JSON.stringify(v)}`).join("\n")}\n</IfModule>`;
  const iis = `<!-- IIS (web.config) -->\n<system.webServer>\n  <httpProtocol>\n    <customHeaders>\n${pairs.map(([k, v]) => `      <add name="${k}" value="${v.replace(/"/g, "&quot;")}" />`).join("\n")}\n    </customHeaders>\n  </httpProtocol>\n</system.webServer>`;
  if (BUILDERS.has(builder) || host === "github") return `# ${builder || "GitHub Pages"} doesn't let you add response headers yourself.\n# If your domain runs through Cloudflare, add them there:\n${cloudflare}`;
  const own = { vercel, netlify, cloudflare, nginx, apache, litespeed: apache, iis }[host];
  if (own) return `# Your site is hosted on ${HOST_LABEL[host]}.\n${own}`;
  return `# We couldn't tell where your site is hosted. Use the block for your host.\n\n${nginx}\n\n${apache}\n\n${vercel}\n\n${netlify}`;
}
const HOST_LABEL = { vercel: "Vercel", netlify: "Netlify", cloudflare: "Cloudflare (or behind it)", nginx: "an Nginx server", apache: "an Apache server", litespeed: "a LiteSpeed server", iis: "a Microsoft IIS server", github: "GitHub Pages" };

/** Code that permanently redirects every address on `from` to the same path on `to`. */
function hostRedirectCode(c, from, to) {
  const host = c.f?.data?.hosting, builder = c.f?.data?.builder;
  if (BUILDERS.has(builder)) return `# In ${builder}'s domain settings, make ${to} the primary domain.\n# ${builder} then sends ${from} to it automatically.`;
  const code = {
    vercel: `# Easiest: Vercel dashboard → your project → Settings → Domains → edit ${from} → "Redirect to ${to}".\n# Or in vercel.json (project root), then redeploy:\n${JSON.stringify({ redirects: [{ source: "/:path*", has: [{ type: "host", value: from }], destination: `https://${to}/:path*`, permanent: true }] }, null, 2)}`,
    netlify: `# Easiest: Netlify → Domain management → set ${to} as the primary domain (Netlify redirects the other).\n# Or in _redirects:\nhttps://${from}/* https://${to}/:splat 301!`,
    cloudflare: `# Cloudflare dashboard → your domain → Rules → Redirect Rules → Create rule\n#   When: Hostname equals ${from}\n#   Then: Dynamic redirect to concat("https://${to}", http.request.uri.path), status 301, preserve query string`,
    nginx: `# Nginx: a separate server block for ${from}\nserver {\n  listen 443 ssl;\n  server_name ${from};\n  # (keep your existing ssl_certificate lines here)\n  return 301 https://${to}$request_uri;\n}`,
    apache: `# Apache or LiteSpeed (.htaccess in your website's root folder)\nRewriteEngine On\nRewriteCond %{HTTP_HOST} ^${from.replace(/\./g, "\\.")}$ [NC]\nRewriteRule ^ https://${to}%{REQUEST_URI} [L,R=301]`,
  };
  code.litespeed = code.apache;
  if (code[host]) return `# Your site is hosted on ${HOST_LABEL[host]}.\n${code[host]}`;
  return `# Use the block for your host.\n\n${code.nginx}\n\n${code.apache}\n\n${code.vercel}`;
}

/** http:// → https:// for the site's own host. */
function httpsRedirectCode(c) {
  const host = c.f?.data?.hosting, builder = c.f?.data?.builder;
  if (BUILDERS.has(builder)) return `# ${builder}: turn on SSL / "Force HTTPS" in the domain or website settings.`;
  const code = {
    vercel: "# Vercel redirects http:// to https:// on its own for every domain added under Settings → Domains.\n# If it doesn't, the domain's DNS points somewhere else: check the domain's records in Settings → Domains.",
    netlify: "# Netlify: Domain management → HTTPS → make sure a certificate is issued; Netlify then redirects http:// itself.",
    github: "# GitHub Pages: repository Settings → Pages → tick \"Enforce HTTPS\".",
    cloudflare: "# Cloudflare dashboard → SSL/TLS → Edge Certificates → turn on \"Always Use HTTPS\".",
    nginx: "# Nginx: send all HTTP traffic to HTTPS\nserver {\n  listen 80;\n  server_name _;\n  return 301 https://$host$request_uri;\n}",
    apache: "# Apache or LiteSpeed (.htaccess)\nRewriteEngine On\nRewriteCond %{HTTPS} off\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]",
  };
  code.litespeed = code.apache;
  return code[host] ? `# Your site is hosted on ${HOST_LABEL[host]}.\n${code[host]}` : `${code.nginx}\n\n${code.apache}\n\n${code.cloudflare}`;
}
const list = (items, n = 8) => (items || []).slice(0, n).map(i => `  ${i.url || i}`).join("\n");

export const CHECKS = {
  // ─── security ───────────────────────────────────────────────────────────────
  https: {
    category: "security", weight: 10, severity: "critical", scope: "site",
    title: "The site isn't served over HTTPS", pass: "Served over HTTPS",
    why: "Without HTTPS, browsers mark the site 'Not secure', and anything visitors type (forms, logins) travels unencrypted.",
    impact: "Visitors see a security warning before your content; contact and checkout forms lose trust; Google uses HTTPS as a ranking signal.",
    steps: c => ["Get a free TLS certificate (most hosts have a one-click Let's Encrypt option; Cloudflare's proxy also provides one).",
      `Make https://${c.host}/ load your site.`, `Redirect every http:// URL to its https:// version with a permanent (301) redirect.`],
    code: c => httpsRedirectCode(c),
    time: "30–60 minutes", expertise: "Hosting control panel or developer",
    verify: c => `Open http://${c.host}/ in a private window. You should land on https://${c.host}/ with a padlock icon.`,
    refs: [ref("Let's Encrypt: getting started", "https://letsencrypt.org/getting-started/"), ref("Google: HTTPS as a ranking signal", "https://developers.google.com/search/blog/2014/08/https-as-ranking-signal")],
  },
  http_redirect: {
    category: "security", weight: 6, severity: "high", scope: "site",
    title: "http:// doesn't redirect to https://", pass: "HTTP redirects to HTTPS",
    why: "Links and bookmarks that use http:// still open an unencrypted copy of the site.",
    impact: "Some visitors and search engines reach the insecure version; link value is split between two addresses.",
    steps: c => [`Add a permanent (301) redirect from http://${c.host}/ (and every path) to the same path on https://.`, "If you use Cloudflare: SSL/TLS → Edge Certificates → turn on 'Always Use HTTPS'."],
    code: c => httpsRedirectCode(c),
    time: "15 minutes", expertise: "Hosting control panel or developer",
    verify: c => `Run: curl -I http://${c.host}/ (you should see "301" and "Location: https://${c.host}/")`,
    refs: [ref("Google: redirects and Google Search", `${G}/crawling-indexing/301-redirects`)],
  },
  tls_cert: {
    category: "security", weight: 8, severity: "high", scope: "site",
    title: "SSL/TLS certificate problem", pass: "Valid SSL/TLS certificate",
    why: "An expired or untrusted certificate makes browsers show a full-page warning instead of your site.",
    impact: "Most visitors leave at the warning; payment and contact forms stop working.",
    steps: () => ["Renew the certificate in your hosting panel (or re-issue it with Let's Encrypt / your CDN).", "Turn on automatic renewal so it can't lapse again.", "Make sure the certificate covers both the www and non-www names."],
    time: "15–30 minutes", expertise: "Hosting control panel",
    verify: c => `Open https://${c.host}/ and click the padlock → certificate: check the expiry date and that no warning appears.`,
    refs: [ref("Let's Encrypt: getting started", "https://letsencrypt.org/getting-started/")],
  },
  mixed_content: {
    category: "security", weight: 6, severity: "medium", scope: "page",
    title: "Insecure (http://) files on HTTPS pages", pass: "No mixed content",
    why: "Browsers block http:// scripts, frames and stylesheets on HTTPS pages, and flag http:// images.",
    impact: "Blocked scripts or styles can break the layout, forms or tracking; the padlock may disappear.",
    steps: () => ["Change each listed http:// address to https:// (most hosts and CDNs serve the same file over HTTPS).", "If a file isn't available over HTTPS, host a copy on your own site."],
    code: c => `# Affected files (first few):\n${(c.f.items || []).flatMap(i => i.files || []).slice(0, 8).map(x => `#   ${x}`).join("\n")}\n# Replace http:// with https:// in your theme or page HTML.`,
    time: "15–60 minutes", expertise: "Website editor or developer",
    verify: () => "Open the page with the browser's developer tools → Console: no 'Mixed Content' messages.",
    refs: [ref("MDN: mixed content", `${MDN}/Security/Mixed_content`)],
  },
  hsts: {
    category: "security", weight: 4, severity: "medium", scope: "site",
    title: "Browsers aren't told to always use https (HSTS)", pass: "HSTS header set",
    why: "Strict-Transport-Security tells browsers to always use HTTPS for your site, even if someone types http://.",
    impact: "Without it, the first visit can be downgraded to an insecure connection on hostile networks (public Wi-Fi).",
    steps: () => ["Confirm every page and subdomain works over HTTPS first.", "Add the Strict-Transport-Security response header (start with a short max-age, then raise it to one year)."],
    code: c => headerCode(c, [["Strict-Transport-Security", "max-age=31536000; includeSubDomains"]]) + (c.f?.data?.hosting === "cloudflare" ? "\n# Or: SSL/TLS → Edge Certificates → HTTP Strict Transport Security (HSTS)." : ""),
    time: "15 minutes", expertise: "Developer or hosting panel",
    verify: c => `Run: curl -sI https://${c.host}/ | grep -i strict-transport-security`,
    refs: [ref("MDN: Strict-Transport-Security", `${MDN}/HTTP/Headers/Strict-Transport-Security`)],
  },
  x_frame: {
    category: "security", weight: 3, severity: "low", scope: "site",
    title: "Other sites can show your pages inside theirs", pass: "Clickjacking protection set",
    why: "Without X-Frame-Options or a CSP frame-ancestors rule, another site can load yours in a hidden frame and trick visitors into clicking.",
    impact: "Low on most brochure sites; higher if you have logins, payments or account actions.",
    steps: () => ["Add the response header X-Frame-Options: SAMEORIGIN, or Content-Security-Policy: frame-ancestors 'self'."],
    code: c => headerCode(c, [["X-Frame-Options", "SAMEORIGIN"]]),
    time: "10 minutes", expertise: "Developer or hosting panel",
    verify: c => `Run: curl -sI https://${c.host}/ | grep -iE "x-frame-options|frame-ancestors"`,
    refs: [ref("MDN: X-Frame-Options", `${MDN}/HTTP/Headers/X-Frame-Options`)],
  },
  x_cto: {
    category: "security", weight: 2, severity: "low", scope: "site",
    title: "A browser safety setting is missing (X-Content-Type-Options)", pass: "MIME sniffing blocked",
    why: "X-Content-Type-Options: nosniff stops browsers from guessing a file's type, which closes a class of script-injection tricks.",
    impact: "Low on its own; a cheap hardening step.",
    steps: () => ["Add the response header X-Content-Type-Options: nosniff to every response."],
    code: c => headerCode(c, [["X-Content-Type-Options", "nosniff"]]),
    time: "10 minutes", expertise: "Developer or hosting panel",
    verify: c => `Run: curl -sI https://${c.host}/ | grep -i x-content-type-options`,
    refs: [ref("MDN: X-Content-Type-Options", `${MDN}/HTTP/Headers/X-Content-Type-Options`)],
  },
  csp: {
    category: "security", weight: 2, severity: "low", scope: "site",
    title: "No limit on which scripts can run on your site (CSP)", pass: "Content-Security-Policy set",
    why: "A Content-Security-Policy limits where scripts may load from, which reduces the damage of an injected script.",
    impact: "Defence in depth. Detected as missing; that is a configuration gap, not a confirmed vulnerability.",
    steps: () => ["Start with a report-only policy (Content-Security-Policy-Report-Only) listing the domains your scripts and styles come from.", "Watch for violations for a week, then switch to an enforcing Content-Security-Policy."],
    code: c => {
      // A starting policy from the scripts the homepage really loads, sent as report-only so nothing breaks yet.
      const hosts = (c.f?.data?.script_hosts || []).slice(0, 12).map(h => `https://${h}`);
      const policy = `default-src 'self'; script-src 'self' ${hosts.join(" ") || "https://www.googletagmanager.com"}; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self' https: data:; connect-src 'self' https:; frame-ancestors 'self'`;
      return `# Report-only first: it logs what would be blocked without blocking anything.\n${hosts.length ? "# Script hosts come from the scripts your homepage loads; other pages may load more.\n" : ""}${headerCode(c, [["Content-Security-Policy-Report-Only", policy]])}`;
    },
    time: "1–3 hours", expertise: "Developer",
    verify: c => `Run: curl -sI https://${c.host}/ | grep -i content-security-policy`,
    refs: [ref("MDN: Content Security Policy", `${MDN}/HTTP/CSP`)],
  },
  dnssec: {
    category: "security", weight: 2, severity: "low", scope: "site",
    title: "DNSSEC isn't enabled", pass: "DNSSEC enabled",
    why: "DNSSEC signs your DNS records so resolvers can detect forged answers that would send visitors or email elsewhere.",
    impact: "Low for most small sites; recommended when your registrar and DNS host support it with one click.",
    steps: () => ["In your DNS host (e.g. Cloudflare: DNS → Settings → DNSSEC), enable DNSSEC.", "Copy the DS record it gives you into your domain registrar's DNSSEC settings (some registrars do this automatically)."],
    time: "15 minutes", expertise: "Registrar / DNS access",
    verify: c => `Look up the DS record for ${c.org} (for example: dig DS ${c.org}). It should return a record.`,
    refs: [ref("RFC 4033: DNS Security Introduction", "https://www.rfc-editor.org/rfc/rfc4033")],
  },

  // ─── email ──────────────────────────────────────────────────────────────────
  spf: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "Your email has no list of approved senders (SPF)", pass: "SPF record found",
    why: "SPF lists the servers allowed to send email for your domain. Without it, anyone can send mail that claims to be from you, and your own mail is more likely to land in spam.",
    impact: "Customers can receive convincing fake emails from your domain; invoices and replies you send may go to spam.",
    steps: c => {
      const p = c.f.data?.provider;
      if (p) return [`Your email is handled by ${p.name} (seen in ${p.via === "mx" ? "your MX records" : "your DNS"}: ${p.evidence}).`,
        `In your DNS provider, add ONE TXT record on ${c.org} (name "@") with the value shown below.`,
        "If other services send email as you (newsletters, invoicing), add their include: to the same record — never create a second SPF record."];
      if (!c.f.data?.mx_count) return [`List every service that sends email as @${c.org} (website forms, invoices, newsletters, transactional email such as Resend or SendGrid).`,
        `If any do: ask each one for its SPF value and publish ONE TXT record on ${c.org} that includes them all, ending in ~all.`,
        `If none do: publish the record below. It tells receivers to reject any mail claiming to be from ${c.org}.`,
        `(${c.org} has no MX records, so it doesn't receive email; we couldn't see who sends for it from DNS.)`];
      return [`Ask your email provider (or check its help pages) for its SPF "include" value; we couldn't tell which provider you use from DNS.`,
        `Add ONE TXT record on ${c.org} (name "@") combining every service that sends email as you, ending in ~all.`];
    },
    code: c => {
      const p = c.f.data?.provider;
      if (p) return `; Type: TXT   Name: @  (${c.org})\nv=spf1 include:${p.include} ~all`;
      if (!c.f.data?.mx_count) return `; Type: TXT   Name: @  (${c.org})\n; If services send email as @${c.org}, list them:\nv=spf1 include:<service-include> ~all\n\n; Only if nothing sends email as @${c.org}:\nv=spf1 -all`;
      return `; Type: TXT   Name: @  (${c.org})\n; Replace <provider-include> with the value from your email provider:\nv=spf1 include:<provider-include> ~all`;
    },
    time: "15 minutes", expertise: "DNS access",
    verify: c => `Look up TXT records for ${c.org} (for example: dig TXT ${c.org} +short). Exactly one should start with "v=spf1".`,
    refs: [ref("RFC 7208: SPF", "https://www.rfc-editor.org/rfc/rfc7208")],
  },
  spf_multiple: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "More than one SPF record", pass: "Single SPF record",
    why: "A domain may publish only one SPF record. With two or more, receivers treat SPF as broken (a 'permerror') for every message.",
    impact: "SPF fails for all your email, so legitimate mail is more likely to be rejected or marked as spam.",
    steps: () => ["Merge the records into one: keep one 'v=spf1', every include:/ip4:/ip6: from all records, and one ending (~all or -all).", "Delete the extra TXT records.", "Check the merged record stays within 10 DNS lookups."],
    code: c => `; Current records on ${c.org}:\n${(c.f.data?.records || []).map(r => `;   ${r}`).join("\n")}\n; Merged suggestion (check every service is still listed before publishing):\n${c.f.data?.merged || ""}`,
    time: "15 minutes", expertise: "DNS access",
    verify: c => `Run: dig TXT ${c.org} +short | grep -c "v=spf1" (should print 1)`,
    refs: [ref("RFC 7208 §4.5: multiple records", "https://www.rfc-editor.org/rfc/rfc7208#section-4.5")],
  },
  spf_syntax: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "SPF record has syntax errors", pass: "SPF syntax valid",
    why: "Receivers stop evaluating an SPF record with an invalid term, so the whole record fails.",
    impact: "SPF fails for your email, which hurts deliverability and lets spoofed mail through.",
    steps: c => ["Fix the terms named above (typos such as 'inlcude:' or a missing domain are common).", `Keep a single record on ${c.org} that starts with v=spf1.`],
    time: "15 minutes", expertise: "DNS access",
    verify: c => `Re-check the TXT record on ${c.org} and run this check again.`,
    refs: [ref("RFC 7208 §12: SPF syntax", "https://www.rfc-editor.org/rfc/rfc7208#section-12")],
  },
  spf_lookups: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "SPF needs more than 10 DNS lookups", pass: "SPF within the 10-lookup limit",
    why: "SPF allows at most 10 DNS lookups (include, a, mx, ptr, exists, redirect). Past that, receivers return a permanent error.",
    impact: "SPF fails for your email even though the record looks right.",
    steps: () => ["Remove includes for services you no longer use.", "Replace 'a' and 'mx' mechanisms with ip4:/ip6: ranges where the addresses are stable.", "Ask your providers whether they offer a flatter include."],
    code: c => `; Lookups counted: ${c.f.data?.lookups}\n; Includes followed:\n${(c.f.data?.tree || []).map(t => `;   ${t.via} ${t.domain}`).join("\n")}`,
    time: "30–60 minutes", expertise: "DNS access, some email knowledge",
    verify: () => "Run this check again: it counts the lookups the record needs.",
    refs: [ref("RFC 7208 §4.6.4: DNS lookup limits", "https://www.rfc-editor.org/rfc/rfc7208#section-4.6.4")],
  },
  spf_include: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "An SPF include or redirect is broken", pass: "Every SPF include resolves",
    why: "Each include: and redirect= in your SPF record must point at a domain that publishes exactly one SPF record. If one doesn't, receivers stop evaluating SPF with a permanent error; includes that repeat waste part of the 10-lookup limit.",
    impact: "SPF can fail for all your mail even though your own record looks right.",
    steps: () => ["Look at each include: / redirect= target named above.", "Remove includes for services you no longer use, and any include that appears twice.", "For a provider you still use, copy the exact include from its current setup guide (they sometimes change)."],
    code: c => `; Your record: ${c.f.data?.record || ""}\n; Includes followed:\n${(c.f.data?.tree || []).map(t => `;   ${t.via} ${t.domain}: ${t.records === null ? "no answer" : `${t.records} SPF record${t.records === 1 ? "" : "s"}`}`).join("\n")}`,
    time: "15–45 minutes", expertise: "DNS access, some email knowledge",
    verify: () => "Run this check again: it follows every include and redirect.",
    refs: [ref("RFC 7208 §5.2: include", "https://www.rfc-editor.org/rfc/rfc7208#section-5.2"), ref("RFC 7208 §6.1: redirect", "https://www.rfc-editor.org/rfc/rfc7208#section-6.1")],
  },
  spf_permissive: {
    category: "email", weight: 8, severity: "critical", scope: "site",
    title: "SPF allows any server to send as you (+all)", pass: "SPF policy restricts senders",
    why: "'+all' (or 'all' with no qualifier) means every server on the internet is authorised to send email as your domain.",
    impact: "Spoofed email from your domain passes SPF, making phishing in your name easier.",
    steps: () => ["Change the ending of your SPF record from +all to ~all (soft fail) or -all (fail).", "Make sure every service that legitimately sends for you is listed before the ending."],
    code: c => `; Current: ${c.f.data?.record || ""}\n; Suggested:\n${String(c.f.data?.record || "v=spf1 ~all").replace(/[+]?all\s*$/i, "~all")}`,
    time: "10 minutes", expertise: "DNS access",
    verify: c => `Run: dig TXT ${c.org} +short (the SPF record should end in ~all or -all)`,
    refs: [ref("RFC 7208 §5.1: all", "https://www.rfc-editor.org/rfc/rfc7208#section-5.1")],
  },
  spf_root: {
    category: "email", weight: 8, severity: "medium", scope: "site",
    title: "No SPF record on the root domain (mail is sent from a subdomain)", pass: "SPF on the root domain",
    why: "Your sending service uses a subdomain (such as send.yourdomain) as the envelope sender, and that subdomain has SPF. The root domain has none, so it can be used as an envelope sender by anyone.",
    impact: "Low while DMARC is enforced (quarantine or reject), because spoofed From: addresses then fail DMARC anyway. Higher while DMARC is p=none or missing.",
    steps: c => (c.f.data?.mx_count
      ? ["Your root domain receives mail (it has MX records), so it may also send mail from your mailbox.", `Ask your mailbox provider for its SPF value and publish ONE SPF record on ${c.org}.`, "Keep the sending subdomain's own SPF record as it is."]
      : [`Nothing seems to send mail with ${c.org} itself as the envelope sender: it has no MX records and your sending service uses ${(c.f.data?.subdomains || []).map(s => s.name).join(", ")}.`,
        `Publish "v=spf1 -all" on ${c.org}. It tells receivers to reject mail that uses the bare domain as its sender.`,
        "If some service does send with the root domain as envelope sender, list it in this record instead of using -all. Keep the subdomain's SPF record as it is."]),
    code: c => (c.f.data?.mx_count ? `; Type: TXT   Name: @  (${c.org})\nv=spf1 include:<your-mailbox-provider> ~all`
      : `; Type: TXT   Name: @  (${c.org})\nv=spf1 -all\n\n; Leave your sending subdomain's record unchanged:\n${(c.f.data?.subdomains || []).map(s => `; ${s.name}  TXT  ${s.record}`).join("\n")}`),
    time: "10 minutes", expertise: "DNS access",
    verify: c => `Run: dig TXT ${c.org} +short (one record starting with v=spf1)`,
    refs: [ref("RFC 7208: SPF", "https://www.rfc-editor.org/rfc/rfc7208")],
  },
  dmarc_misplaced: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "DMARC record is on www, not on your email domain", pass: "DMARC on your email domain",
    why: "Receivers look up DMARC at _dmarc.<the part after the @>. Your record sits under your website's host name (for example _dmarc.www.yourdomain), which only covers addresses @that host, not name@yourdomain.",
    impact: "Mail claiming to be from @yourdomain has no DMARC policy, so spoofed messages aren't blocked or reported to you.",
    steps: c => [`Create a TXT record named _dmarc on ${c.org} (in most DNS panels the name is just "_dmarc").`, "Give it the value of your existing www record, shown below.", "Then delete the _dmarc.www record, unless you really send mail from @www addresses."],
    code: c => `; Type: TXT   Name: _dmarc   (${c.org})\n${c.f.data?.host_record || "v=DMARC1; p=none; rua=mailto:dmarc-reports@" + c.org}`,
    time: "10 minutes", expertise: "DNS access",
    verify: c => `Run: dig TXT _dmarc.${c.org} +short (should return one record starting "v=DMARC1")`,
    refs: [ref("RFC 7489 §6.6.3: policy discovery", "https://www.rfc-editor.org/rfc/rfc7489#section-6.6.3")],
  },
  spf_provider_missing: {
    category: "email", weight: 0, severity: "medium", scope: "site",
    title: "Your email provider isn't in your SPF record", pass: "Email provider listed in SPF",
    why: "Your MX records show the provider that hosts your mailbox, but its SPF include isn't in your record, so mail sent through it may fail SPF.",
    impact: "Replies and invoices sent from your mailbox may land in spam.",
    steps: c => [`Edit your existing SPF record on ${c.org} (don't add a second one).`, `Add include:${c.f.data?.provider?.include} before the final ~all / -all.`],
    code: c => `; Current: ${c.f.data?.record}\n; Edited:\n${c.f.data?.suggested}`,
    time: "10 minutes", expertise: "DNS access",
    verify: c => `Run: dig TXT ${c.org} +short (the SPF record should contain include:${c.f.data?.provider?.include})`,
    refs: [ref("RFC 7208: SPF", "https://www.rfc-editor.org/rfc/rfc7208")],
  },
  dmarc: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "Anyone can send email that looks like it comes from you (DMARC)", pass: "DMARC record found",
    why: "DMARC tells receivers what to do with mail that fails SPF/DKIM checks for your domain, and sends you reports about who is sending as you.",
    impact: "Mailbox providers (Gmail, Yahoo, Outlook) increasingly require DMARC for bulk senders; without it, spoofing goes unreported.",
    steps: c => [`Add a TXT record named _dmarc on ${c.org}.`, "Start with the policy p=none and a reporting address. It's a valid policy that blocks nothing and shows you who sends as you.", "After 2–4 weeks of clean reports, move to p=quarantine, then p=reject."],
    code: c => `; Type: TXT   Name: _dmarc  (${c.org})\nv=DMARC1; p=none; rua=mailto:dmarc-reports@${c.org}`,
    time: "15 minutes", expertise: "DNS access",
    verify: c => `Run: dig TXT _dmarc.${c.org} +short (should return one record starting "v=DMARC1")`,
    refs: [ref("RFC 7489: DMARC", "https://www.rfc-editor.org/rfc/rfc7489")],
  },
  dmarc_invalid: {
    category: "email", weight: 8, severity: "high", scope: "site",
    title: "DMARC record is invalid", pass: "DMARC record valid",
    why: "Receivers ignore a DMARC record they can't parse, or more than one record for the same name.",
    impact: "Your DMARC policy has no effect.",
    steps: c => ["Fix the problems named above.", `Keep exactly one TXT record at _dmarc.${c.f.data?.domain || c.org} starting with v=DMARC1 and including p=.`],
    time: "15 minutes", expertise: "DNS access",
    verify: c => `dig TXT _dmarc.${c.f.data?.domain || c.org} +short`,
    refs: [ref("RFC 7489 §6.3: DMARC record format", "https://www.rfc-editor.org/rfc/rfc7489#section-6.3")],
  },
  dmarc_policy: {
    category: "email", weight: 8, severity: "medium", scope: "site",
    title: "DMARC is in monitor-only mode (p=none)", pass: "DMARC policy enforced",
    why: "With p=none, receivers deliver spoofed mail normally; the record only produces reports.",
    impact: "Phishing that impersonates your domain is still delivered.",
    steps: () => ["Read your DMARC aggregate reports to confirm all your real senders pass SPF or DKIM.", "Change p=none to p=quarantine; after a few clean weeks, p=reject."],
    code: c => `; Current: ${c.f.data?.record}\n; Next step:\n${String(c.f.data?.record || "").replace(/p\s*=\s*none/i, "p=quarantine")}`,
    time: "15 minutes (after 2–4 weeks of reports)", expertise: "DNS access, email reports",
    verify: c => `Run: dig TXT _dmarc.${c.f.data?.domain || c.org} +short (p= should be quarantine or reject)`,
    refs: [ref("RFC 7489 §6.3: the p= tag", "https://www.rfc-editor.org/rfc/rfc7489#section-6.3")],
  },
  dkim_unverified: {
    category: "email", weight: 0, severity: "info", scope: "site",
    title: "DKIM couldn't be confirmed", pass: "DKIM key found",
    why: "DKIM signs your outgoing mail. Its key lives at <selector>._domainkey.<domain>, and the selector is only visible in a real email's headers, so we can only test common selectors.",
    impact: "Not a confirmed problem: your provider may use a selector we didn't test. DKIM matters for DMARC to pass when mail is forwarded.",
    steps: c => {
      const p = c.f.data?.provider;
      return [p ? `In ${p.name}'s admin console, find the DKIM / email authentication settings and turn signing on if it's off.` : "In your email provider's admin console, find the DKIM settings and turn signing on.",
        "Publish the DNS record it gives you.", "Send yourself an email and check the headers for 'dkim=pass'."];
    },
    time: "15–30 minutes", expertise: "Email admin + DNS access",
    verify: () => "Open a message you sent → 'Show original' (Gmail) → look for DKIM: PASS.",
    refs: [ref("RFC 6376: DKIM", "https://www.rfc-editor.org/rfc/rfc6376")],
  },
  mx_missing: {
    category: "email", weight: 0, severity: "info", scope: "site",
    title: "The domain has no MX records", pass: "MX records found",
    why: "MX records tell other mail servers where to deliver email for your domain.",
    impact: "Email sent to addresses at this domain can't be delivered. Fine if you don't use email here.",
    steps: c => [`If you use email addresses at ${c.org}, add the MX records your email provider gives you.`],
    time: "15 minutes", expertise: "DNS access",
    verify: c => `dig MX ${c.org} +short`,
    refs: [ref("RFC 5321 §5: MX records", "https://www.rfc-editor.org/rfc/rfc5321#section-5")],
  },

  // ─── domain (operational alerts; not part of the score) ────────────────────
  domain_expiry: {
    category: "domain", weight: 0, severity: "high", scope: "site",
    title: "Domain registration expires soon", pass: "Domain registration valid",
    why: "When a domain registration lapses, your website and email stop working, and the name can be bought by someone else.",
    impact: "Complete outage of website and email; risk of losing the domain.",
    steps: c => [`Log in to your registrar (${c.f.data?.registrar || "the company you bought the domain from"}) and renew ${c.org}.`, "Turn on auto-renew and check the card on file is current.", "Make sure the registrar contact email is one you read."],
    time: "10 minutes", expertise: "Registrar account access",
    verify: c => `Look up ${c.org} on a WHOIS/RDAP service and check the new expiry date.`,
    refs: [ref("ICANN Lookup (RDAP)", "https://lookup.icann.org/")],
  },

  // ─── technical SEO ──────────────────────────────────────────────────────────
  robots_blocked: {
    category: "technical", weight: 10, severity: "critical", scope: "site",
    title: "robots.txt blocks search engines from the whole site", pass: "robots.txt lets search engines crawl",
    why: "A 'Disallow: /' rule for Googlebot or all crawlers ('*') tells search engines not to crawl any page.",
    impact: "Pages drop out of Google over time; new pages never get indexed.",
    steps: () => ["Open /robots.txt and remove 'Disallow: /' from the 'User-agent: *' and 'User-agent: Googlebot' groups.", "Disallow only the private paths you need (for example /admin/)."],
    code: c => `# https://${c.host}/robots.txt\nUser-agent: *\nDisallow: /admin/\n\nSitemap: https://${c.host}/sitemap.xml`,
    time: "10 minutes", expertise: "Website editor or developer",
    verify: c => `Open https://${c.host}/robots.txt and use Google Search Console → Settings → robots.txt report.`,
    refs: [ref("Google: introduction to robots.txt", `${G}/crawling-indexing/robots/intro`)],
  },
  robots_missing: {
    category: "technical", weight: 2, severity: "low", scope: "site",
    title: "No robots.txt file", pass: "robots.txt present",
    why: "robots.txt isn't required, but it is where crawlers look for your sitemap and for any areas to skip.",
    impact: "Minor: search engines crawl normally, but can't discover your sitemap from it.",
    steps: c => [`Create https://${c.host}/robots.txt with the content below.`],
    code: c => `User-agent: *\nAllow: /\n\nSitemap: https://${c.host}/sitemap.xml`,
    time: "10 minutes", expertise: "Website editor or developer",
    verify: c => `Open https://${c.host}/robots.txt: it should load as plain text.`,
    refs: [ref("Google: create a robots.txt file", `${G}/crawling-indexing/robots/create-robots-txt`)],
  },
  sitemap: {
    category: "technical", weight: 5, severity: "medium", scope: "site",
    title: "No valid XML sitemap", pass: "XML sitemap found",
    why: "A sitemap lists the pages you want indexed, helping search engines find new and deep pages quickly.",
    impact: "New or poorly linked pages take longer to be discovered.",
    steps: c => ["Generate a sitemap (most CMSs do it automatically; WordPress: Settings or an SEO plugin).", `Publish it at https://${c.host}/sitemap.xml and add a 'Sitemap:' line to robots.txt.`, "Submit it in Google Search Console → Sitemaps."],
    code: c => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://${c.host}/</loc></url>\n  <url><loc>https://${c.host}/about</loc></url>\n  <url><loc>https://${c.host}/contact</loc></url>\n</urlset>`,
    time: "15–30 minutes", expertise: "Website editor or developer",
    verify: c => `Open https://${c.host}/sitemap.xml and check Search Console → Sitemaps shows 'Success'.`,
    refs: [ref("Google: build and submit a sitemap", `${G}/crawling-indexing/sitemaps/build-sitemap`)],
  },
  sitemap_errors: {
    category: "technical", weight: 4, severity: "medium", scope: "page",
    title: "Sitemap lists URLs that aren't indexable", pass: "Sitemap URLs are indexable",
    why: "A sitemap should only list final, indexable pages. Redirects, errors and noindex pages waste crawl budget and confuse search engines.",
    impact: "Search engines trust the sitemap less, and real pages can be crawled less often.",
    steps: () => ["Remove broken and noindex URLs from the sitemap.", "Replace redirected URLs with their final destination.", "If the sitemap is generated, fix the generator settings so these pages are excluded."],
    code: c => `# Listed in the sitemap but not indexable:\n${(c.f.items || []).slice(0, 10).map(i => `#   ${i.url}  (${i.actual})`).join("\n")}`,
    time: "15–45 minutes", expertise: "Website editor or developer",
    verify: () => "Use 'Re-check' on this issue: we request each listed URL again, and a URL you removed from the sitemap counts as fixed. Search Console → Sitemaps clears its errors after Google re-reads the sitemap.",
    refs: [ref("Google: sitemaps overview", `${G}/crawling-indexing/sitemaps/overview`)],
  },
  noindex_home: {
    category: "technical", weight: 10, severity: "critical", scope: "site",
    title: "The homepage tells search engines not to index it", pass: "Homepage is indexable",
    why: "A 'noindex' in the robots meta tag or the X-Robots-Tag response header removes the page from Google's results.",
    impact: "Your homepage, usually your most important page, won't appear in search.",
    steps: () => ["Remove 'noindex' from the homepage's <meta name=\"robots\"> tag (WordPress: Settings → Reading → untick 'Discourage search engines').", "If the evidence shows an X-Robots-Tag header, remove noindex from it in your server, CDN or hosting settings.", "Request indexing in Google Search Console → URL Inspection."],
    code: () => '<!-- Remove this from the homepage <head>: -->\n<meta name="robots" content="noindex">',
    time: "10 minutes", expertise: "Website editor",
    verify: c => `View the source of https://${c.host}/ and search for "noindex", and check the response headers for X-Robots-Tag; then use URL Inspection in Search Console.`,
    refs: [ref("Google: block indexing with noindex", `${G}/crawling-indexing/block-indexing`)],
  },
  noindex_pages: {
    category: "technical", weight: 0, severity: "info", scope: "page",
    title: "Pages marked noindex", pass: "No unexpected noindex pages",
    why: "These pages ask search engines not to index them. That's right for thank-you, login or duplicate pages, and wrong for anything you want found.",
    impact: "If any of these should rank, they currently can't.",
    steps: () => ["Review the list. For each page that should appear in Google, remove 'noindex' from its robots meta tag.", "Leave noindex on pages that shouldn't be found (checkout, login, internal search)."],
    time: "10–30 minutes", expertise: "Website editor",
    verify: () => "Re-run the audit, or inspect each URL in Search Console.",
    refs: [ref("Google: block indexing with noindex", `${G}/crawling-indexing/block-indexing`)],
  },
  canonical: {
    category: "technical", weight: 3, severity: "low", scope: "page",
    title: "Pages don't say which address is the main one (canonical tag)", pass: "Canonical tags present",
    why: "A canonical tag names the preferred URL of a page, so tracking parameters and duplicate paths don't split ranking signals.",
    impact: "Search engines may index a parameter or duplicate version instead of the page you want.",
    steps: () => ["Add <link rel=\"canonical\" href=\"…\"> to every page, pointing at the page's own clean URL (most SEO plugins do this automatically)."],
    code: c => `<link rel="canonical" href="${c.f.items?.[0]?.url || `https://${c.host}/`}">`,
    time: "15–30 minutes", expertise: "Developer or SEO plugin",
    verify: () => "View source on an affected page and look for rel=\"canonical\".",
    refs: [ref("Google: consolidate duplicate URLs", `${G}/crawling-indexing/consolidate-duplicate-urls`)],
  },
  canonical_conflict: {
    category: "technical", weight: 4, severity: "medium", scope: "page",
    title: "Canonical tags point to another, broken or redirected URL", pass: "Canonical tags are consistent",
    why: "A canonical that points to a different page, an error page or a redirect sends search engines conflicting signals.",
    impact: "The wrong URL may be indexed, or the page may be dropped as a duplicate.",
    steps: () => ["For each page listed, set the canonical to the page's own final URL (unless it really is a duplicate of the target).", "Never point a canonical at a redirect, a 404 or another domain by mistake."],
    time: "15–45 minutes", expertise: "Developer or SEO plugin",
    verify: () => "Re-run the audit and inspect affected URLs in Search Console ('User-declared canonical' vs 'Google-selected canonical').",
    refs: [ref("Google: consolidate duplicate URLs", `${G}/crawling-indexing/consolidate-duplicate-urls`)],
  },
  broken_links: {
    category: "technical", weight: 8, severity: "high", scope: "page",
    title: "Broken internal links", pass: "No broken internal links",
    why: "Links to pages that return 404 (or another 'not found'-type error) waste crawl budget and dead-end visitors. Server errors are reported separately.",
    impact: "Visitors leave; search engines see a poorly maintained site and can't reach the missing content.",
    steps: () => ["For each broken URL, either restore the page, update the links to the correct page, or add a 301 redirect to the closest live page.", "Each broken URL is listed with the pages that link to it."],
    code: c => `# Broken links found (target ← linked from):\n${(c.f.items || []).slice(0, 10).map(i => `#   ${i.url} (${i.actual}) ← ${(i.from || []).slice(0, 2).join(", ")}`).join("\n")}`,
    time: "15–60 minutes", expertise: "Website editor",
    verify: () => "Use 'Re-check' on this issue after fixing: we request each broken URL again, and a URL the linking pages no longer link to counts as fixed.",
    refs: [ref("Google: make links crawlable", `${G}/crawling-indexing/links-crawlable`)],
  },
  server_errors: {
    category: "technical", weight: 6, severity: "high", scope: "page",
    title: "Pages failing to load (5xx errors or timeouts)", pass: "No server errors",
    why: "Server errors and timeouts mean neither visitors nor search engines can see the page.",
    impact: "Repeated 5xx errors make Google crawl less and can drop pages from the index.",
    steps: () => ["Check your hosting error logs for these URLs at the time of the audit.", "Fix the failing code or plugin, or raise server resources if the site is overloaded."],
    time: "30 minutes – several hours", expertise: "Developer or host support",
    verify: () => "Use 'Re-check' on this issue; each URL should return 200.",
    refs: [ref("Google: HTTP status codes and Search", `${G}/crawling-indexing/http-network-errors`)],
  },
  redirect_chains: {
    category: "technical", weight: 3, severity: "medium", scope: "page",
    title: "Links on your site take visitors through extra hops", pass: "No redirect chains",
    why: "A link that redirects two or more times slows visitors down and loses a little crawl efficiency at each hop.",
    impact: "Slower navigation; diluted link signals.",
    steps: () => ["Change your internal links to point straight at the final address of each chain listed here.", "Collapse redirect rules so old URLs go straight to the final destination."],
    code: c => `# Chains found:\n${(c.f.items || []).slice(0, 8).map(i => `#   ${i.actual}`).join("\n")}`,
    time: "15–45 minutes", expertise: "Website editor or developer",
    verify: c => `Run: curl -sIL <old URL> | grep -i "^location" (it should print one line at most)`,
    refs: [ref("Google: redirects and Google Search", `${G}/crawling-indexing/301-redirects`)],
  },
  duplicate_titles: {
    category: "technical", weight: 4, severity: "medium", scope: "page",
    title: "Several pages share the same title", pass: "Page titles are unique",
    why: "When pages share a title, search engines can't tell which one to show and may pick the wrong one.",
    impact: "Pages compete with each other and the less relevant one may rank.",
    steps: () => ["Give every page a unique title that describes that page's specific topic or service.", "If two pages really cover the same thing, merge them and redirect one to the other."],
    time: "5 minutes per page", expertise: "Website editor",
    verify: () => "Re-run the audit; each title should appear once.",
    refs: [ref("Google: influencing title links", `${G}/appearance/title-link`)],
  },
  duplicate_descriptions: {
    category: "technical", weight: 2, severity: "low", scope: "page",
    title: "Several pages share the same meta description", pass: "Meta descriptions are unique",
    why: "Repeated descriptions make search results look the same and are often ignored by Google.",
    impact: "Lower click-through from search results.",
    steps: () => ["Write a unique, specific description for each listed page (50–160 characters)."],
    time: "5 minutes per page", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: control your snippets", `${G}/appearance/snippet`)],
  },
  duplicate_content: {
    category: "technical", weight: 4, severity: "medium", scope: "page",
    title: "Some pages say almost the same thing", pass: "No duplicate content found",
    why: "Pages whose main text is the same or almost the same compete with each other; search engines usually index only one.",
    impact: "The page you want may not be the one that ranks.",
    steps: () => ["If two addresses show the same page (with and without www, http and https, or with and without a trailing slash), redirect one to the other permanently (301).", "If they are really two pages about the same thing, merge them into one and redirect the old address to it.", "If both must stay, rewrite one so it's clearly different, or point its canonical tag at the main version."],
    time: "30–90 minutes", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: consolidate duplicate URLs", `${G}/crawling-indexing/consolidate-duplicate-urls`)],
  },
  orphan_pages: {
    category: "technical", weight: 2, severity: "low", scope: "page",
    title: "Pages nothing on your site links to", pass: "No orphan pages found",
    why: "These URLs are in your sitemap but no page we crawled links to them, so visitors can't navigate to them and search engines see them as unimportant.",
    impact: "Hard-to-find pages rank poorly. (Candidates only: a link may exist on a page outside the crawl limit.)",
    steps: () => ["Link to each important page from a relevant page, menu or footer.", "Remove pages you no longer need from the sitemap."],
    time: "15–30 minutes", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: make links crawlable", `${G}/crawling-indexing/links-crawlable`)],
  },
  url_structure: {
    category: "technical", weight: 2, severity: "low", scope: "page",
    title: "Hard-to-read URLs", pass: "Readable URLs",
    why: "Short, lower-case, hyphenated URLs are easier to read and share, and match how people search.",
    impact: "Minor: readable URLs get slightly better click-through and are easier to link to.",
    steps: () => ["For new pages, use short lower-case words separated by hyphens.", "Only change existing URLs if you add a 301 redirect from the old address."],
    time: "Varies", expertise: "Website editor or developer",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: URL structure best practices", `${G}/crawling-indexing/url-structure`)],
  },
  deep_pages: {
    category: "technical", weight: 2, severity: "low", scope: "page",
    title: "Pages buried more than 3 clicks from the homepage", pass: "Pages within 3 clicks",
    why: "Pages that take many clicks to reach are crawled less often and get less internal link value.",
    impact: "Deep pages rank and get discovered more slowly.",
    steps: () => ["Link important deep pages from the homepage, main menu, category pages or related posts."],
    time: "15–30 minutes", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: make links crawlable", `${G}/crawling-indexing/links-crawlable`)],
  },
  broken_external: {
    category: "technical", weight: 2, severity: "low", scope: "page",
    title: "Broken outbound links", pass: "No broken outbound links",
    why: "Links to other sites that no longer work frustrate visitors.",
    impact: "Small trust and usability cost.",
    steps: () => ["Update or remove each broken outbound link listed."],
    time: "10–20 minutes", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: link best practices", `${G}/crawling-indexing/links-crawlable`)],
  },
  js_rendered: {
    category: "technical", weight: 0, severity: "info", scope: "page",
    title: "Pages that may need JavaScript to show content", pass: "Content present in HTML",
    why: "These pages return very little text in their HTML but load many scripts. Google can render JavaScript, but with delay, and many AI crawlers don't.",
    impact: "Content may be indexed late, or not read by AI tools. (Heuristic: we don't run JavaScript.)",
    steps: () => ["Check the page with Search Console → URL Inspection → View crawled page.", "If content is missing, use server-side rendering or pre-rendering for key pages."],
    time: "Varies", expertise: "Developer",
    verify: () => "URL Inspection → 'View crawled page' shows your main text.",
    refs: [ref("Google: JavaScript SEO basics", `${G}/crawling-indexing/javascript/javascript-seo-basics`)],
  },

  // ─── on-page SEO ────────────────────────────────────────────────────────────
  title: {
    category: "onpage", weight: 8, severity: "medium", scope: "page",
    title: "Missing or badly sized page titles", pass: "Page titles OK",
    why: "The title is the blue link in Google and the first thing AI tools read. 10–70 characters naming the page's topic works best.",
    impact: "Titles that are missing, too short or cut off get fewer clicks and weaker relevance.",
    steps: () => ["Write a unique title for each listed page: main topic or service first, brand last.", "Keep it between 10 and 70 characters, with the important words first."],
    code: c => {
      const s = (c.f?.items || []).filter(i => i.suggest).slice(0, 6);
      return s.length ? `<!-- Shorter titles made from your own, with the middle part dropped. Check each still says what the page offers. -->\n${s.map(i => `<!-- ${pathOf(i.url)} -->\n<title>${i.suggest}</title>`).join("\n")}`
        : "<title>WHAT THIS PAGE OFFERS | YOUR BRAND</title>";
    },
    time: "5 minutes per page", expertise: "Website editor",
    verify: () => "Re-run the audit, or view each page's source.",
    refs: [ref("Google: influencing title links", `${G}/appearance/title-link`)],
  },
  desc: {
    category: "onpage", weight: 6, severity: "medium", scope: "page",
    title: "Missing or badly sized meta descriptions", pass: "Meta descriptions OK",
    why: "The meta description is often the text under your link in search results and in shared links.",
    impact: "Missing or cut-off descriptions mean Google picks a random snippet, which usually gets fewer clicks.",
    steps: () => ["Write a 50–160 character description for each listed page: what the page offers and why to click."],
    code: () => '<meta name="description" content="WHAT THIS PAGE OFFERS AND FOR WHOM, AND WHY TO CLICK: ONE OR TWO SENTENCES, 50 TO 160 CHARACTERS.">',
    time: "5 minutes per page", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: control your snippets", `${G}/appearance/snippet`)],
  },
  h1: {
    category: "onpage", weight: 5, severity: "medium", scope: "page",
    title: "Pages without one clear main heading", pass: "One H1 per page",
    why: "The H1 is the page's main heading. One clear H1 tells visitors and search engines what the page is about.",
    impact: "Readers and screen readers have to work out what the page is about.",
    steps: c => {
      const twice = (c.f?.items || []).filter(i => i.h1s?.length > 1 && new Set(i.h1s.map(t => t.toLowerCase())).size === 1);
      return [twice.length ? `On ${twice.length === c.f.items.length ? "these pages" : `${twice.length} of these pages`} the same H1 appears twice: usually the page template shows the title and the article text starts with it again. Delete one of them, most often the one at the top of the article text.`
        : "Give each listed page a single <h1> describing its main topic; turn other H1s into <h2>."];
    },
    code: c => {
      const two = (c.f?.items || []).filter(i => i.h1s?.length > 1).slice(0, 3);
      return two.length ? two.map(i => new Set(i.h1s.map(t => t.toLowerCase())).size === 1
        ? `<!-- ${pathOf(i.url)} shows this H1 ${i.h1s.length} times. Keep one and delete the other: -->\n<h1>${i.h1s[0]}</h1>`
        : `<!-- ${pathOf(i.url)} now has ${i.h1s.length} H1 headings. Keep the main one and make the others H2: -->\n<h1>${i.h1s[0]}</h1>\n${i.h1s.slice(1).map(t => `<h2>${t}</h2>`).join("\n")}`).join("\n\n")
        : "<h1>WHAT THIS PAGE IS ABOUT</h1>";
    },
    time: "5 minutes per page", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: headings and helpful content", `${G}/fundamentals/seo-starter-guide`)],
  },
  heading_order: {
    category: "onpage", weight: 2, severity: "low", scope: "page",
    title: "Headings skip levels", pass: "Heading levels in order",
    why: "Jumping from H1 to H4 makes the page outline confusing for screen readers and harder to scan.",
    impact: "Minor accessibility and readability cost.",
    steps: c => {
      const top = sharedSkip(c.f);
      return top ? [`The same heading, "${top.text}", skips a level on ${top.n} pages, so it sits in a part every page shares (header, footer or sidebar). Fix it once there.`, `Make it an H${top.from + 1}, or, if it's only a small title (a footer column, for example), make it plain text styled with CSS.`]
        : ["Use headings in order (H1 → H2 → H3); pick heading levels by structure, not by font size."];
    },
    code: c => {
      const top = sharedSkip(c.f) || ((c.f?.items || []).find(i => i.skip) ? { ...(c.f.items.find(i => i.skip).skip), n: 1 } : null);
      return top ? `<!-- now: <h${top.to}>${top.text}</h${top.to}> right after an H${top.from} -->\n<h${top.from + 1}>${top.text}</h${top.from + 1}>\n<!-- or, if it only needs to look like a small title: -->\n<p class="footer-title">${top.text}</p>` : null;
    },
    time: c => (sharedSkip(c.f) ? "10 minutes" : "5–10 minutes per page"), expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("W3C: headings tutorial", "https://www.w3.org/WAI/tutorials/page-structure/headings/")],
  },
  img_alt: {
    category: "onpage", weight: 4, severity: "medium", scope: "page",
    title: "Images have no description for Google and screen readers", pass: "Images have alt text",
    why: "Alt text describes an image to screen readers and search engines. Decorative images should use an empty alt=\"\".",
    impact: "Images can't be found in image search and the page is less accessible.",
    steps: () => ["Add a short, specific alt attribute to each informative image.", "Use alt=\"\" for purely decorative images."],
    code: c => {
      const src = (c.f?.items || []).flatMap(i => i.examples || []).slice(0, 3);
      return src.length ? src.map(s => `<img src="${s}" alt="SAY WHAT THIS PICTURE SHOWS, IN A FEW WORDS">`).join("\n") + '\n<!-- a purely decorative image gets an empty alt: alt="" -->'
        : '<img src="your-photo.jpg" alt="SAY WHAT THIS PICTURE SHOWS, IN A FEW WORDS">';
    },
    time: "1–2 minutes per image", expertise: "Website editor",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: image SEO best practices", `${G}/appearance/google-images`), ref("W3C: alt decision tree", "https://www.w3.org/WAI/tutorials/images/decision-tree/")],
  },
  og: {
    category: "onpage", weight: 3, severity: "low", scope: "site",
    title: "Shared links show no picture or summary", pass: "Social preview tags present",
    why: "Open Graph tags control the title, text and image shown when your link is shared on WhatsApp, LinkedIn or Facebook.",
    impact: "Shared links look bare, so fewer people click them.",
    steps: () => ["Add og:title, og:description, og:image and og:url to the homepage (and other key pages)."],
    code: c => `<meta property="og:title" content="Your Business: what you do">\n<meta property="og:description" content="One sentence about your business.">\n<meta property="og:image" content="https://${c.host}/share-image.jpg">\n<meta property="og:url" content="https://${c.host}/">\n<meta property="og:type" content="website">`,
    time: "15 minutes", expertise: "Website editor",
    verify: () => "Paste your URL into a WhatsApp or LinkedIn message and check the preview.",
    refs: [ref("The Open Graph protocol", "https://ogp.me/")],
  },

  headline_clear: {
    category: "onpage", weight: 4, severity: "medium", scope: "site", since: 3,
    title: "Your headline doesn't say what you do", pass: "Headline says something about the business",
    why: "The page title and main heading are the first things Google, AI assistants and visitors read. 'Home' or 'Welcome' tells them nothing.",
    impact: "Visitors leave without knowing they're in the right place, and search engines have less to match you with.",
    steps: () => ["Rewrite the main heading as what you do, who for and where, for example 'Family dentist in Cuttack, open 7 days'.", "Start the page title with the same words, then your business name.", "Remove 'Home' and 'Welcome to' from both."],
    code: () => `<title>SERVICE in CITY | YOUR BUSINESS NAME</title>
<h1>SERVICE for CUSTOMERS in CITY</h1>`,
    time: "15 minutes", expertise: "Business owner",
    verify: () => "Show only the heading to someone who doesn't know you: can they say what you sell?",
    refs: [ref("Google: title links", `${G}/appearance/title-link`)],
  },
  location_named: {
    category: "onpage", weight: 3, severity: "medium", scope: "site", since: 3,
    title: "Your town isn't in your title or main heading", pass: "Your town is in your title or main heading",
    why: "Customers search and ask with a place: 'best salon in Bhubaneswar'. Your own data gives your town, but your title, description and main heading don't.",
    impact: "You're a weaker match for local searches and for 'near me' questions to AI assistants.",
    steps: () => ["Add your town to the page title and the main heading, once each, in a natural sentence.", "If you serve several towns, name the main one there and list the others further down."],
    code: () => "<title>SERVICE in CITY | YOUR BUSINESS NAME</title>",
    time: "10 minutes", expertise: "Business owner",
    verify: () => "Open the homepage and read the browser tab and main heading: your town should be there.",
    refs: [ref("Google: SEO starter guide", `${G}/fundamentals/seo-starter-guide`)],
  },
  subheadings: {
    category: "onpage", weight: 2, severity: "low", scope: "site", since: 3, needs_text: true,
    title: "Long homepage without clear subheadings", pass: "Homepage split up with subheadings",
    why: "Subheadings split a page into parts. People scan them to find what they need, and software uses them to see what each part is about.",
    impact: "Visitors miss important parts of the page, and it's harder to pick out one clear answer from it.",
    steps: () => ["Split the homepage into sections: services, prices, reviews, questions, contact.", "Give each section a real H2 heading, not just bold text.", "Make each heading say something specific: 'Root canal from ₹3,500' is better than 'Our services'."],
    time: "30 minutes", expertise: "Website editor",
    verify: () => "Read only the headings: they should tell the story of the page.",
    refs: [ref("MDN: heading elements", `${MDN}/HTML/Reference/Elements/Heading_Elements`)],
  },

  // ─── content ────────────────────────────────────────────────────────────────
  thin_content: {
    category: "content", weight: 6, severity: "medium", scope: "page",
    title: "Pages with too little text (under 300 words)", pass: "Pages have substantial content",
    why: "Pages with very little text rarely answer a searcher's question well enough to rank, and give AI tools little to quote.",
    impact: "A visitor, Google or an AI assistant may find a fuller answer on another website.",
    steps: () => ["Expand each important page with what customers ask: services, process, prices, FAQs, location, proof.", "Merge or noindex pages that don't need to rank (tag pages, near-empty categories)."],
    time: "30–60 minutes per page", expertise: "Business owner + writer",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: creating helpful, reliable content", `${G}/fundamentals/creating-helpful-content`)],
  },
  cannibalization: {
    category: "content", weight: 2, severity: "low", scope: "page",
    title: "Pages that compete with each other for the same topic", pass: "No competing pages",
    why: "Pages with almost the same title and heading compete for the same searches.",
    impact: "Search engines split ranking signals between them. (Candidates from titles and headings; confirm with Search Console data.)",
    steps: () => ["Decide which page should rank for the topic.", "Merge the other page into it and redirect, or change its focus to a different topic."],
    time: "30–60 minutes", expertise: "Website editor",
    verify: () => "Re-run the audit; in Search Console, one URL should get the impressions for the query.",
    refs: [ref("Google: consolidate duplicate URLs", `${G}/crawling-indexing/consolidate-duplicate-urls`)],
  },
  stale_content: {
    category: "content", weight: 0, severity: "info", scope: "page",
    title: "Content not updated in over 2 years", pass: "Content recently updated",
    why: "These pages declare a modified/published date more than two years old.",
    impact: "Outdated information (prices, hours, offers) loses trust; refreshed pages often regain visibility.",
    steps: () => ["Review each page: update facts, prices and examples, then update the modified date."],
    time: "20–40 minutes per page", expertise: "Business owner + writer",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`)],
  },

  service_pages: {
    category: "content", weight: 3, severity: "medium", scope: "site", since: 3, needs_text: true,
    title: "Your services don't have their own pages", pass: "Separate pages for what you offer",
    why: "Someone looking for one service wants a page about that service. One homepage that mentions everything briefly rarely answers the question fully.",
    impact: "You have fewer pages that can appear in search or be used in an AI answer. (We count links in the page's HTML; menus added later by scripts can't be seen.)",
    steps: () => ["List your 3 to 5 most valuable services or products.", "Make one page for each: what it is, who it's for, price or range, how long it takes, photos of real work, and how to book.", "Link every page from the homepage with the service's name as the link text."],
    time: "1–2 hours per page", expertise: "Business owner",
    verify: () => "Click each service on your homepage: it should open its own page.",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`), ref("Google: links that can be crawled", `${G}/crawling-indexing/links-crawlable`)],
  },
  about_page: {
    category: "content", weight: 2, severity: "low", scope: "site", since: 3, needs_text: true,
    title: "No About page linked from the homepage", pass: "About page linked",
    why: "An About page says who runs the business, since when, and with what qualifications. Google's guidance asks whether it's clear who is behind a website.",
    impact: "New visitors can't tell who they'd be dealing with.",
    steps: () => ["Write a short About page: the owner's or team's real names, a photo, the year you started, licences or qualifications, and where you work.", "Link it from the menu or the footer."],
    time: "45 minutes", expertise: "Business owner",
    verify: () => "Open your homepage and click 'About'.",
    refs: [ref("Google: creating helpful content (who, how and why)", `${G}/fundamentals/creating-helpful-content`)],
  },

  // ─── AI search readiness ────────────────────────────────────────────────────
  ai: {
    category: "ai", weight: 8, severity: "high", scope: "site",
    title: "robots.txt blocks AI search crawlers", pass: "AI search crawlers allowed",
    why: "ChatGPT search, Claude, Perplexity, Gemini and Copilot use these crawlers to find and read sites. OpenAI says a site that blocks OAI-SearchBot isn't shown in ChatGPT search answers.",
    impact: "AI assistants are less likely to describe or recommend your business accurately. (Allowing crawlers doesn't guarantee mentions.)",
    steps: c => [`Remove the Disallow rules for: ${(c.f.data?.blocked || []).join(", ")}.`, "Or, if you block them on purpose, keep the rules: this is a business choice."],
    code: c => (c.f.data?.blocked || ["OAI-SearchBot"]).map(b => `User-agent: ${b}\nAllow: /`).join("\n\n"),
    time: "10 minutes", expertise: "Website editor or developer",
    verify: c => `Open https://${c.host}/robots.txt and confirm no 'Disallow: /' under those user-agents.`,
    refs: [ref("OpenAI: crawlers", "https://developers.openai.com/api/docs/bots"), ref("Anthropic: crawlers", "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler"), ref("Google: common crawlers (Google-Extended)", `${G}/crawling-indexing/google-common-crawlers`)],
  },
  llms: {
    category: "ai", weight: 0, severity: "info", scope: "site",
    title: "No llms.txt file (optional)", pass: "llms.txt present",
    why: "llms.txt is a proposed plain-text summary of your site for AI tools. Google says its Search and AI features ignore it, and no big AI company has said its assistant uses it. That's why it doesn't count toward your score.",
    impact: "None that we can show today. Do the other fixes first.",
    steps: c => [`Make a draft with the free generator at https://www.heyranks.com/llms-txt-generator?site=${encodeURIComponent(c.host)}: it's built from your own page titles and descriptions.`,
      "Check every line and fill in anything in [brackets].",
      `Upload it so it opens as plain text at https://${c.host}/llms.txt.`],
    code: c => `# ${c.host}\n\n> One paragraph: what you do, who you serve, where.\n\n## Services\n- [Service one](https://${c.host}/services/one): one line\n\n## Contact\n- [Contact](https://${c.host}/contact)`,
    time: "20 minutes", expertise: "Website editor",
    verify: c => `Open https://${c.host}/llms.txt: it should load as plain text.`,
    refs: [ref("Google: what you don't need for AI search", `${G}/fundamentals/ai-optimization-guide`), ref("HeyRanks: llms.txt guide", "https://www.heyranks.com/llms-txt"), ref("llms.txt proposal", "https://llmstxt.org/")],
  },
  schema: {
    category: "ai", weight: 6, severity: "medium", scope: "site",
    title: "Your business details aren't in a form machines can read", pass: "JSON-LD structured data present",
    why: "Structured data states facts about your business (name, address, services, hours) in a form search engines and AI tools read reliably. We look for JSON-LD, the format Google recommends; microdata and RDFa aren't read by this check.",
    impact: "No rich results, and machines must guess basic facts about your business.",
    steps: () => [
      "Copy the code snippet below, fill in every placeholder in CAPS with your real details.",
      "Paste it inside the <head> tag on your homepage (before </head>).",
      "Delete any line that doesn't apply to your business.",
      "Test it with Google's Rich Results Test.",
    ],
    code: c => `<script type="application/ld+json">
${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "LocalBusiness",
  "name": "YOUR BUSINESS NAME",
  "url": `https://${c.host}/`,
  "telephone": "+COUNTRYCODE-YOUR-NUMBER",
  "email": "hello@YOUR-DOMAIN.com",
  "description": "One sentence: what you do, who you serve, where.",
  "address": {
    "@type": "PostalAddress",
    "streetAddress": "DOOR NO, STREET NAME",
    "addressLocality": "CITY",
    "addressRegion": "STATE",
    "postalCode": "POSTCODE",
    "addressCountry": "COUNTRY CODE, LIKE US OR IN"
  },
  "geo": { "@type": "GeoCoordinates", "latitude": "LAT", "longitude": "LNG" },
  "openingHoursSpecification": [
    { "@type": "OpeningHoursSpecification", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"], "opens": "09:00", "closes": "19:00" }
  ],
  "image": `https://${c.host}/images/YOUR-PHOTO.jpg`,
  "priceRange": "$$",
  "sameAs": [
    "https://maps.google.com/?q=YOUR+GOOGLE+MAPS+LINK",
    "https://www.YOUR-MAIN-DIRECTORY.com/YOUR-LISTING",
    "https://www.facebook.com/YOUR-PAGE"
  ]
}, null, 2)}
</script>`,
    time: "20–30 minutes", expertise: "Website editor or developer",
    verify: () => "Paste your URL into https://search.google.com/test/rich-results",
    refs: [ref("Google: intro to structured data", `${G}/appearance/structured-data/intro-structured-data`)],
  },
  schema_identity: {
    category: "ai", weight: 2, severity: "low", scope: "site",
    title: "Structured data doesn't identify the business", pass: "Organization / LocalBusiness markup present",
    why: "The homepage has structured data, but none of type Organization or LocalBusiness, which is what states who you are.",
    impact: "Search engines and AI tools have less certainty about your business name, logo and contact details.",
    steps: () => ["Add an Organization (or LocalBusiness subtype) JSON-LD block to the homepage."],
    time: "20 minutes", expertise: "Website editor or developer",
    verify: () => "Rich Results Test → detected items should include Organization or LocalBusiness.",
    refs: [ref("Google: Organization structured data", `${G}/appearance/structured-data/organization`)],
  },

  ai_snippets: {
    category: "ai", weight: 4, severity: "high", scope: "site", since: 3,
    title: "Your homepage tells Google not to quote it", pass: "Google may quote your homepage",
    why: "A 'nosnippet' or 'max-snippet:0' rule stops Google showing your text in results, and Google says it also stops your page being used in AI Overviews and AI Mode.",
    impact: "Google's AI answers can't use your own words about your business, and your search listing has no description.",
    steps: () => ["Find the robots meta tag on your homepage (or the X-Robots-Tag header on your server). SEO plugins often add it through a setting such as 'No snippet'.", "Remove 'nosnippet', and change 'max-snippet:0' to 'max-snippet:-1'.", "If you block quoting on purpose, leave it: this is a business choice."],
    code: () => '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">',
    time: "10 minutes", expertise: "Website editor",
    verify: () => "View the homepage source and confirm there's no 'nosnippet'.",
    refs: [ref("Google: robots meta tag", `${G}/crawling-indexing/robots-meta-tag`), ref("Google: AI features and your website", `${G}/appearance/ai-features`)],
  },
  schema_contact: {
    category: "ai", weight: 3, severity: "medium", scope: "site", since: 3,
    title: "Structured data is missing your contact details", pass: "Contact details in structured data",
    why: "Your homepage has structured data for the business, but not the phone, email or address a machine needs to match you with your Google profile and listings.",
    impact: "Search engines and AI tools are less sure which business you are, and can show old or wrong contact details.",
    steps: () => ["Add telephone (with country code) to the business block in your structured data.", "If customers visit you, add the full address too.", "Use exactly the same name, phone and address as on your Google Business Profile."],
    code: () => `"telephone": "+COUNTRYCODE-YOUR-NUMBER",
"email": "hello@YOUR-DOMAIN.com",
"address": {
  "@type": "PostalAddress",
  "streetAddress": "DOOR NO, STREET NAME",
  "addressLocality": "CITY",
  "addressRegion": "STATE",
  "postalCode": "POSTCODE",
  "addressCountry": "COUNTRY CODE, LIKE US OR IN"
}`,
    time: "15 minutes", expertise: "Website editor or developer",
    verify: () => "Paste your URL into https://search.google.com/test/rich-results and open the business item: phone and address should be listed.",
    refs: [ref("Google: local business structured data", `${G}/appearance/structured-data/local-business`)],
  },
  site_name: {
    category: "ai", weight: 2, severity: "low", scope: "site", since: 3,
    title: "Your business name isn't stated in the page code", pass: "Business name stated in the page code",
    why: "Google picks the site name it shows next to your result from structured data and the og:site_name tag, among other places. Without them it has to guess from your title or web address.",
    impact: "Your listing can show a web address or a wrong name instead of your business name.",
    steps: () => ["Add the two snippets below to the <head> of your homepage, with your real business name.", "Use the same spelling everywhere: website, Google profile and listings."],
    code: c => `<meta property="og:site_name" content="YOUR BUSINESS NAME">
<script type="application/ld+json">
{ "@context": "https://schema.org", "@type": "WebSite", "name": "YOUR BUSINESS NAME", "url": "https://${c.host}/" }
</script>`,
    time: "10 minutes", expertise: "Website editor",
    verify: () => "View the homepage source and search for og:site_name.",
    refs: [ref("Google: site names", `${G}/appearance/site-names`)],
  },
  profiles_linked: {
    category: "ai", weight: 3, severity: "low", scope: "site", since: 3, needs_text: true,
    title: "Your website doesn't link to your other profiles", pass: "Profiles linked from your website",
    why: "Links to your Google, Facebook, Instagram, LinkedIn or Justdial pages show people and machines that those profiles and this website are the same business.",
    impact: "What's said about you elsewhere is harder to connect to you, and visitors can't check you out before they call.",
    steps: () => ["Link your Google Business Profile and the social or listing pages you really use from the footer.", "List the same links under sameAs in your structured data.", "Leave out profiles you no longer update."],
    code: () => `"sameAs": [
  "https://www.facebook.com/YOUR-PAGE",
  "https://www.instagram.com/YOUR-PAGE",
  "https://www.linkedin.com/company/YOUR-COMPANY"
]`,
    time: "15 minutes", expertise: "Website editor",
    verify: () => "Open your homepage and click each profile link: it should open your own page.",
    refs: [ref("Google: Organization structured data (sameAs)", `${G}/appearance/structured-data/organization`)],
  },
  faq: {
    category: "ai", weight: 4, severity: "medium", scope: "site", since: 3, needs_text: true,
    title: "Customers' questions aren't answered on your website", pass: "Customer questions answered",
    why: "People ask AI assistants full questions. A page that has the question and a short, direct answer gives an assistant something it can use; general marketing text doesn't.",
    impact: "Assistants take the answer from a website that does cover it. (Answering questions doesn't guarantee a mention.)",
    steps: () => ["Write down the 5 questions customers ask you most often, in their words: price, time, area, what's included, how to book.", "Put each question in its own heading on the homepage or an FAQ page, with a 2 or 3 sentence answer under it.", "Give real facts: an amount, a number of days, a place."],
    code: () => `<h2>Common questions</h2>
<h3>How much does a SERVICE cost in CITY?</h3>
<p>From AMOUNT. The price depends on ONE OR TWO REAL FACTORS.</p>
<h3>How soon can I get an appointment?</h3>
<p>Usually within NUMBER days. Call or WhatsApp +COUNTRYCODE-YOUR-NUMBER.</p>`,
    time: "45 minutes", expertise: "Business owner",
    verify: () => "Open the page and check each question is a heading with its answer below it.",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`), ref("Google: AI features and your website", `${G}/appearance/ai-features`)],
  },

  // ─── performance ────────────────────────────────────────────────────────────
  perf_score: {
    category: "performance", weight: 8, severity: "medium", scope: "site",
    title: "Your homepage is slow on phones", pass: "Good mobile performance",
    why: "Google's Lighthouse lab test (mobile, throttled) scores how fast the page loads and becomes usable.",
    impact: "Slow pages lose visitors, especially on mobile data; speed is part of Google's page experience signals.",
    steps: c => [...((c.f.data?.opportunities || []).length ? [] : ["Run PageSpeed Insights on your homepage and start with its biggest suggestions."]), ...(c.f.data?.opportunities || []).slice(0, 4).map(o => `${o.title}${o.display ? ` (${o.display})` : ""}`)],
    time: "1–6 hours", expertise: "Developer",
    verify: c => `Run https://pagespeed.web.dev/analysis?url=https://${c.host}/ on mobile.`,
    refs: [ref("PageSpeed Insights: lab vs field data", "https://developers.google.com/speed/docs/insights/v5/about")],
  },
  lcp: {
    category: "performance", weight: 4, severity: "medium", scope: "site",
    title: "Your homepage takes too long to show its main content", pass: "LCP within 2.5 s",
    why: "LCP measures when the main content appears. Google's 'good' threshold is 2.5 seconds or less.",
    impact: "Visitors stare at an empty or half-loaded page and leave.",
    steps: () => ["Compress and correctly size the largest image (often the hero); serve WebP/AVIF.", "Preload the hero image and critical font.", "Cut render-blocking CSS/JS and slow server response time."],
    time: "1–4 hours", expertise: "Developer",
    verify: c => `Test https://${c.host}/ on PageSpeed Insights: Largest Contentful Paint should be 2.5 s or less.`,
    refs: [ref("web.dev: Largest Contentful Paint", "https://web.dev/articles/lcp")],
  },
  cls: {
    category: "performance", weight: 3, severity: "medium", scope: "site",
    title: "The page jumps around while it loads", pass: "CLS within 0.1",
    why: "Cumulative Layout Shift measures how much content jumps around while loading. 'Good' is 0.1 or less.",
    impact: "Visitors mis-tap buttons and lose their place.",
    steps: () => ["Give images, videos and embeds width/height attributes.", "Reserve space for ads, banners and cookie notices.", "Avoid inserting content above existing content."],
    time: "1–3 hours", expertise: "Developer",
    verify: () => "Test your homepage on PageSpeed Insights: Cumulative Layout Shift should be 0.1 or less.",
    refs: [ref("web.dev: Cumulative Layout Shift", "https://web.dev/articles/cls")],
  },
  inp: {
    category: "performance", weight: 3, severity: "medium", scope: "site",
    title: "The page reacts slowly to taps and clicks", pass: "INP within 200 ms",
    why: "Interaction to Next Paint, measured from real Chrome users, shows how quickly the page responds to input. 'Good' is 200 ms or less.",
    impact: "The page feels laggy; visitors repeat taps or give up.",
    steps: () => ["Break up long JavaScript tasks; defer or remove heavy third-party scripts.", "Avoid large re-renders on click handlers."],
    time: "2–8 hours", expertise: "Developer",
    verify: () => "In the real-user data on PageSpeed Insights, Interaction to Next Paint should be 200 ms or less. That data covers the last 28 days, so it changes slowly.",
    refs: [ref("web.dev: Interaction to Next Paint", "https://web.dev/articles/inp")],
  },
  tbt: {
    category: "performance", weight: 2, severity: "low", scope: "site",
    title: "Scripts freeze the page while it loads", pass: "Total Blocking Time OK",
    why: "Total Blocking Time is Lighthouse's lab measure of how long scripts block input while loading (≤ 200 ms is good).",
    impact: "A lab warning sign for slow interactions.",
    steps: () => ["Remove unused JavaScript; defer non-critical scripts; review third-party tags."],
    time: "1–4 hours", expertise: "Developer",
    verify: () => "Test your homepage on PageSpeed Insights: Total Blocking Time should be 200 ms or less.",
    refs: [ref("web.dev: Total Blocking Time", "https://web.dev/articles/tbt")],
  },

  // ─── user experience ────────────────────────────────────────────────────────
  viewport: {
    category: "ux", weight: 6, severity: "high", scope: "site",
    title: "Your page isn't set up for phone screens", pass: "Mobile viewport set",
    why: "Without a viewport meta tag, phones render the page at desktop width and shrink it.",
    impact: "Tiny text and pinch-zooming on mobile, where most visitors are; hurts mobile rankings.",
    steps: () => ["Add the viewport tag to every page's <head>."],
    code: () => '<meta name="viewport" content="width=device-width, initial-scale=1">',
    time: "5 minutes", expertise: "Website editor",
    verify: () => "Open the site on a phone: text should be readable without zooming.",
    refs: [ref("MDN: viewport meta tag", `${MDN}/HTML/Viewport_meta_tag`)],
  },
  lang: {
    category: "ux", weight: 2, severity: "low", scope: "site",
    title: "Page language isn't declared", pass: "Page language declared",
    why: "<html lang=\"…\"> tells screen readers how to pronounce the text and helps translation tools.",
    impact: "Screen readers may read the page in the wrong language.",
    steps: () => ["Add the lang attribute to the <html> tag."],
    code: () => '<html lang="en">',
    time: "5 minutes", expertise: "Website editor",
    verify: () => "View source: the first tag should be <html lang=\"…\">.",
    refs: [ref("W3C: declaring language in HTML", "https://www.w3.org/International/questions/qa-html-language-declarations")],
  },
  a11y_score: {
    category: "ux", weight: 6, severity: "medium", scope: "site",
    title: "Some visitors will find your homepage hard to use", pass: "Good Lighthouse accessibility score",
    why: "Lighthouse runs automated accessibility checks (contrast, labels, names). Automated tools catch roughly a third of issues; a manual review is still needed.",
    impact: "Some visitors can't read or use parts of the page; also a legal risk in some markets.",
    steps: c => [...((c.f.data?.failures || []).length ? [] : ["Run PageSpeed Insights on your homepage and fix what its Accessibility section lists."]), ...(c.f.data?.failures || []).slice(0, 6).map(a => `Fix this: ${a.title}${a.items ? ` (${a.items} element${a.items === 1 ? "" : "s"})` : ""}`)],
    time: "1–4 hours", expertise: "Developer or designer",
    verify: c => `Test https://${c.host}/ on PageSpeed Insights: Accessibility should be 90 or more.`,
    refs: [ref("W3C: WCAG 2.2 quick reference", "https://www.w3.org/WAI/WCAG22/quickref/")],
  },
  form_labels: {
    category: "ux", weight: 2, severity: "low", scope: "page",
    title: "Form fields without labels", pass: "Form fields labelled",
    why: "Fields without a label (or aria-label) can't be identified by screen readers; placeholders vanish while typing.",
    impact: "Some visitors can't complete your contact or checkout forms.",
    steps: () => ["Add a <label for=\"fieldId\"> (or aria-label) to every input on the listed pages."],
    code: c => {
      const seen = new Set(), fields = (c.f?.items || []).flatMap(i => i.fields || []).filter(f => { const k = `${f.tag}|${f.id}|${f.name}|${f.placeholder}`; return !seen.has(k) && seen.add(k); }).slice(0, 3);
      if (!fields.length) return '<label for="email">Email</label>\n<input id="email" name="email" type="email">';
      return fields.map((f, n) => {
        const label = f.placeholder || (f.name || f.id || "").replace(/[-_]+/g, " ").replace(/^\w/, x => x.toUpperCase()) || "WHAT TO TYPE HERE";
        const id = f.id || f.name || `field-${n + 1}`;
        const at = [`id="${id}"`, f.name && `name="${f.name}"`, f.type && `type="${f.type}"`, f.placeholder && `placeholder="${f.placeholder}"`].filter(Boolean).join(" ");
        return `<!-- the ${f.tag}${f.name ? ` named "${f.name}"` : f.placeholder ? ` "${f.placeholder}"` : ""} -->\n<label for="${id}">${label}</label>\n<${f.tag} ${at}>${f.tag === "textarea" ? "</textarea>" : ""}\n<!-- or, without a visible label: <${f.tag} ${at} aria-label="${label}"> -->`;
      }).join("\n\n");
    },
    time: "10–20 minutes", expertise: "Website editor or developer",
    verify: () => "Re-run the audit.",
    refs: [ref("W3C: labeling controls", "https://www.w3.org/WAI/tutorials/forms/labels/")],
  },

  // ─── conversion ─────────────────────────────────────────────────────────────
  cta: {
    category: "conversion", weight: 4, severity: "medium", scope: "site",
    title: "No clear call to action on the homepage", pass: "Clear call to action found",
    why: "Visitors need an obvious next step: call, book, get a quote, buy.",
    impact: "Interested visitors leave without contacting you. (Detected from button and link text; we can't see images.)",
    steps: () => ["Add one primary action button above the fold with a specific verb ('Book a consultation', 'Get a quote').", "Repeat it at the end of the page."],
    time: "30 minutes", expertise: "Website editor",
    verify: () => "Ask someone new to your site what they'd click first.",
    refs: [ref("Google: SEO starter guide (user-first design)", `${G}/fundamentals/seo-starter-guide`)],
  },
  contact_info: {
    category: "conversion", weight: 4, severity: "medium", scope: "site",
    title: "No phone, email or contact link on the homepage", pass: "Contact details easy to find",
    why: "Visitors who are ready to buy look for a phone number, email, WhatsApp or contact page.",
    impact: "Ready-to-buy visitors can't reach you quickly.",
    steps: () => ["Add a clickable phone link (tel:), email or WhatsApp link, and a 'Contact' link in the header or footer."],
    code: () => '<a href="tel:+COUNTRYCODENUMBER">Call +COUNTRYCODE NUMBER</a>\n<a href="https://wa.me/COUNTRYCODENUMBER">WhatsApp us</a>',
    time: "15 minutes", expertise: "Website editor",
    verify: () => "On a phone, tap the number: it should open the dialler.",
    refs: [ref("Google: SEO starter guide", `${G}/fundamentals/seo-starter-guide`)],
  },
  trust_signals: {
    category: "conversion", weight: 2, severity: "low", scope: "site",
    title: "No visible reviews or testimonials", pass: "Trust signals found",
    why: "Reviews, testimonials, client logos and case studies reassure new visitors.",
    impact: "Lower enquiry rate from first-time visitors. (Detected from page text and Review schema; images aren't read.)",
    steps: () => ["Add 3–5 short, real testimonials with names (with permission).", "Link to your Google reviews; mark up genuine reviews with Review schema only where Google's guidelines allow."],
    time: "30–60 minutes", expertise: "Business owner",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: review snippet guidelines", `${G}/appearance/structured-data/review-snippet`)],
  },
  analytics: {
    category: "conversion", weight: 2, severity: "low", scope: "site",
    title: "No analytics found in the page HTML", pass: "Analytics installed",
    why: "Without analytics you can't see where visitors come from or whether changes work.",
    impact: "You can't measure enquiries or the effect of fixes. (We look for common tools in the HTML the server sends. Analytics added later by another script, or server-side analytics, isn't visible to us; if you already have it, ignore this.)",
    steps: () => ["Install a privacy-friendly analytics tool (Google Analytics 4, Plausible, Matomo or similar).", "Set up a conversion event for form submits and phone clicks."],
    time: "30 minutes", expertise: "Website editor",
    verify: () => "Visit your site and check the tool's real-time report.",
    refs: [ref("Google Analytics 4: set up", "https://support.google.com/analytics/answer/9304153")],
  },
  privacy_link: {
    category: "conversion", weight: 2, severity: "low", scope: "site",
    title: "No privacy policy link on the homepage", pass: "Privacy policy linked",
    why: "A privacy policy is expected (and often legally required) when you collect names, emails or use analytics.",
    impact: "Lower trust on forms; possible compliance risk.",
    steps: () => ["Publish a privacy policy page and link it in the footer of every page."],
    time: "30–60 minutes", expertise: "Business owner (legal review recommended)",
    verify: () => "Re-run the audit.",
    refs: [ref("Google: SEO starter guide", `${G}/fundamentals/seo-starter-guide`)],
  },

  tap_to_call: {
    category: "conversion", weight: 3, severity: "medium", scope: "site", since: 3, needs_text: true,
    title: "Your phone number can't be tapped to call", pass: "Tap to call or WhatsApp",
    why: "Your number is on the page as plain text. On many phones, visitors then have to copy it by hand.",
    impact: "Some customers who are ready to call give up.",
    steps: () => ["Turn the number into a link, as in the code below.", "Put it at the top of the page, and add a WhatsApp link if you use WhatsApp for business."],
    code: () => `<a href="tel:+COUNTRYCODENUMBER">Call +COUNTRYCODE NUMBER</a>
<a href="https://wa.me/91XXXXXXXXXX">Message us on WhatsApp</a>`,
    time: "10 minutes", expertise: "Website editor",
    verify: () => "Open the site on your phone and tap the number: the dialler should open.",
    refs: [ref("The tel: link standard (RFC 3966)", "https://www.rfc-editor.org/rfc/rfc3966")],
  },
  reviews_linked: {
    category: "conversion", weight: 3, severity: "medium", scope: "site", since: 3, needs_text: true,
    title: "No link to reviews people can check", pass: "Link to independent reviews",
    why: "Anyone can write a testimonial on their own website. A link to your page on a review site lets people check for themselves.",
    impact: "First-time visitors have less reason to trust you.",
    steps: c => c.f?.data?.online
      ? ["Create a free profile on a review site that covers online products, such as Trustpilot, G2, Capterra or Product Hunt.", "Ask recent customers for an honest review there. Never buy or write reviews yourself: it breaks these sites' rules.", "Once you have a few, add the link near your main button."]
      : ["Copy the link to your Google reviews from your Google Business Profile. A Justdial or Practo page works too.", "Add it near your main button, for example 'Read our reviews on Google'.", "Ask recent customers for an honest review. Never buy or write reviews yourself: it breaks Google's rules."],
    code: c => (c.f?.data?.online ? '<a href="YOUR-REVIEW-PAGE-LINK">Read our reviews</a>' : '<a href="YOUR-GOOGLE-REVIEW-LINK">Read our reviews on Google</a>'),
    time: "15 minutes", expertise: "Business owner",
    verify: () => "Click the link on your homepage: your reviews should open.",
    refs: [ref("Google Business Profile: get more reviews", "https://support.google.com/business/answer/3474122")],
  },
  location_shown: {
    category: "conversion", weight: 3, severity: "low", scope: "site", since: 3, needs_text: true,
    title: "Visitors can't see where you are or which areas you serve", pass: "Address, map or service area shown",
    why: "Local customers check the place first. It also needs to match your Google Business Profile.",
    impact: "Nearby customers can't tell whether you're close enough, and AI assistants have no place to match you with.",
    steps: () => ["Put your full address, as text, in the footer of every page, with a link to Google Maps.", "If you travel to customers, list the towns or areas you serve instead.", "Write it exactly as on your Google Business Profile."],
    code: () => '<address>DOOR NO, STREET, CITY, STATE POSTCODE<br><a href="YOUR-GOOGLE-MAPS-LINK">Get directions</a></address>',
    time: "15 minutes", expertise: "Website editor",
    verify: () => "Open your homepage: the address or areas should be readable text, not a picture.",
    refs: [ref("Google Business Profile: guidelines for names and addresses", "https://support.google.com/business/answer/3038177")],
  },
  opening_hours: {
    category: "conversion", weight: 2, severity: "low", scope: "site", since: 3, needs_text: true,
    title: "Opening hours aren't on your homepage", pass: "Opening hours shown",
    why: "'Open now' is one of the first things local customers want to know, and one of the facts an AI assistant is asked for.",
    impact: "People call when you're closed, or pick a business that shows its hours.",
    steps: () => ["Add your hours as text in the footer, for example 'Mon–Sat, 9 am–7 pm'.", "Add openingHoursSpecification to your structured data.", "Keep them the same as on your Google Business Profile, including holidays."],
    code: () => `"openingHoursSpecification": [
  { "@type": "OpeningHoursSpecification", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"], "opens": "09:00", "closes": "19:00" }
]`,
    time: "10 minutes", expertise: "Website editor",
    verify: () => "Open your homepage and find today's hours.",
    refs: [ref("Google: local business structured data", `${G}/appearance/structured-data/local-business`)],
  },
  prices_shown: {
    category: "conversion", weight: 2, severity: "low", scope: "site", since: 3, needs_text: true,
    title: "No prices or price guide", pass: "Prices or a price guide shown",
    why: "'How much does it cost?' is a common question to AI assistants and on the phone. Without any figure on your site, the answer comes from somebody else's.",
    impact: "People who need a price before they call go to a business that gives one.",
    steps: () => ["Show a price, a range, or a 'starting from' amount for your main services.", "If every job is different, say what the price depends on and give one real example.", "Show the currency and whether tax is included."],
    time: "30 minutes", expertise: "Business owner",
    verify: () => "Open your homepage: a new customer should find a rough price within a minute.",
    refs: [],
  },

  // ─── market intelligence (opportunities; never part of the health score) ────
  kw_striking: {
    category: "keywords", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "Keywords ranking just off page one", pass: "",
    why: "These keywords already rank in positions 11–20 (measured by the provider). Small improvements can move them onto page one, where most clicks happen.",
    impact: "Potentially the quickest organic traffic gains. (Positions and volumes from the data provider; not guaranteed.)",
    steps: () => ["Improve the ranking page for each keyword: add the topic to the title and H1, expand the section answering it, add internal links to the page."],
    time: "30–60 minutes per page", expertise: "Website editor",
    verify: () => "Compare positions in the next audit or in Search Console.",
    refs: [ref("Google: SEO starter guide", `${G}/fundamentals/seo-starter-guide`)],
  },
  kw_gap: {
    category: "keywords", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "Relevant keywords you don't rank for", pass: "",
    why: "The provider associates these searches with your site's topic, but your site doesn't rank for them.",
    impact: "Content opportunities with measured search demand.",
    steps: () => ["Pick the keywords that match services you offer.", "Create or expand a page dedicated to each, answering the searcher's question directly."],
    time: "1–3 hours per page", expertise: "Business owner + writer",
    verify: () => "Track positions in later audits.",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`)],
  },
  answers_short: {
    category: "content", weight: 0, severity: "info", scope: "page", opportunity: true,
    title: "Questions on your pages don't get a quick answer", pass: "",
    why: "These headings ask a question, but the first paragraph under them is longer than 60 words. A reader, or an assistant looking for one clear answer, has to search for it.",
    impact: "A short answer is easier to read and easier to quote. The details can stay below it.",
    steps: () => ["Under each question listed here, write the answer in one or two sentences, about 20 to 40 words.", "Put the fact people want first: a price, a number of days, yes or no.", "Leave the longer explanation as it is, below the short answer."],
    code: c => `<h2>${String(c.f.items?.[0]?.question || "HOW LONG DOES IT TAKE?").replace(/[<>&]/g, "")}</h2>\n<p>THE ANSWER IN ONE OR TWO SENTENCES, WITH THE REAL NUMBER OR FACT.</p>\n<p>The longer explanation you already have.</p>`,
    time: "10 minutes per question", expertise: "Business owner",
    verify: () => "Read only the first paragraph under each question: does it answer it?",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`), ref("Google: AI search guide", `${G}/fundamentals/ai-optimization-guide`)],
  },
  facts_backed: {
    category: "content", weight: 0, severity: "info", scope: "page", opportunity: true,
    title: "Articles without a figure or a source", pass: "",
    why: "We found no number (a price, a duration, a percentage) and no link to a source in these articles. They only make general statements.",
    impact: "General statements are on every website. A real figure or a named source gives people, and assistants, a reason to use yours.",
    steps: () => ["Add two or three real figures from your own work: a price range, how long it takes, how many you have done.", "Where you state a fact from somewhere else, name the source and link to it.", "Never make up a number. Leave it out if you can't back it up."],
    time: "30 minutes per article", expertise: "Business owner + writer",
    verify: () => "Open the article: every important claim has a figure or a source you can point to.",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`)],
  },
  competitor_gap: {
    category: "competitors", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "Competitors have basics you're missing", pass: "",
    why: "We ran the same checks on the competitors you track. They pass these checks; you don't.",
    impact: "Closing these gaps removes easy reasons for search engines and AI tools to prefer them.",
    steps: () => ["Open All findings and look up each gap listed here: every one has its own steps and code.", "Start with the ones that take 10 to 15 minutes."],
    time: "10–60 minutes each", expertise: "Website editor or developer",
    verify: () => "Re-run the audit.",
    refs: [],
  },
  ai_visibility_gap: {
    category: "ai_visibility", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "AI assistants didn't mention you for these questions", pass: "",
    why: "We asked the listed AI assistants (through their APIs) the questions you track. Your brand wasn't in the answers below.",
    impact: "Customers asking AI assistants may not hear about you. API answers can differ from what consumer apps show, and answers change over time.",
    steps: () => ["Publish clear pages answering these questions with your specific offer, location and proof.", "Get mentioned on sites the assistants cite (directories, reviews, local press).", "Keep your structured data and AI-crawler access in place."],
    time: "Ongoing", expertise: "Business owner + writer",
    verify: () => "Re-run the AI visibility check next week.",
    refs: [ref("Google: creating helpful content", `${G}/fundamentals/creating-helpful-content`)],
  },
  ai_facts: {
    category: "ai", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "Correct what AI gets wrong about you", pass: "",
    why: "We asked Claude about you by name, with web search on, and compared its answer with your website.",
    impact: "A customer who asks AI about you gets the wrong facts, or none. One page of plain facts gives every assistant the same correct answer.",
    steps: c => [`Copy the text below to a page on your website, for example ${c.host}/facts, and link to it from your footer.`, "Replace everything in [BRACKETS] with your real details, and read the rest: publish only what's true.",
      ...(c.f.data?.namesake ? [`If ${c.f.data.namesake} isn't yours, add this line near the top: "We are not connected to ${c.f.data.namesake}."`, "Use your full name with your city or country on your homepage, your Google Business Profile and your social pages."] : []), "Make your prices and contact details say the same thing on every other page."],
    code: c => c.f.data?.text || null, code_label: "Text to add to your website",
    time: "15–30 minutes", expertise: "Business owner",
    verify: () => "We ask AI about you again next month and show what changed.",
    refs: [],
  },
  ai_outreach: {
    category: "ai_visibility", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "Ask a website AI reads to list you", pass: "",
    why: "This is one of the pages Claude read before it answered your customers' question.",
    impact: "Assistants name the businesses that other websites mention. A site can say no, and being listed doesn't guarantee AI will mention you.",
    steps: c => [`Open ${c.f.data?.url || "the page"}.`, "Find its contact form, a 'suggest a listing' link or the editor's email.", "Copy the message below, replace everything in [BRACKETS] and send it."],
    code: c => c.f.data?.text || null, code_label: "Message to send",
    time: "15 minutes", expertise: "Business owner",
    verify: () => "We ask AI the same question again next month and show whether it mentions you.",
    refs: [],
  },
  gbp_gaps: {
    category: "local", weight: 0, severity: "info", scope: "site", opportunity: true,
    title: "Your Google Business Profile is missing things AI assistants use", pass: "",
    why: "Google Maps, AI Overviews and Gemini answer local questions (\"best dentist near me\", \"is it open now?\") from your Google Business Profile. Gaps here are easy reasons for them to name a rival instead.",
    impact: "A complete profile with steady reviews is one of the strongest signals for local recommendations.",
    steps: c => (c.f.items || []).map(i => i.fix || i.actual).filter(Boolean).slice(0, 8),
    time: "30–60 minutes, then a few minutes a week for reviews", expertise: "Business owner",
    verify: () => "Changes can take a few days to show on Google. The next weekly audit re-reads your profile.",
    refs: [ref("Google: tips to improve your local ranking", "https://support.google.com/business/answer/7091"), ref("Google Business Profile", "https://business.google.com/")],
  },

  // ─── what an expert reviewer catches by reading (score version 4) ───────────
  // conditional: only reported when it applies, so no result after a fix (the form is gone, say) means it's fixed.
  readable_without_js: {
    category: "ai", weight: 6, severity: "high", scope: "site", since: 4,
    title: "Your homepage is almost empty without JavaScript", pass: "Homepage text readable without JavaScript",
    why: "Your homepage's own code holds almost no text. Google can run JavaScript, sometimes with a delay. Many AI crawlers read only the code they're sent, so to them the page looks blank. (We don't run JavaScript either, so this is what they'd see.)",
    impact: "AI assistants may have nothing to say about you, or repeat what other websites say.",
    steps: () => ["Ask your developer to send the main text in the first HTML response: server-side rendering, static generation or pre-rendering.", "If the site was made with an AI website builder or React, look for a 'pre-render' or 'SSR' setting.",
      "At the very least put your name, what you do, your town, services, prices and phone number in the HTML.", "If the domain has lapsed or only forwards visitors, renew it or use a normal (301) redirect."],
    time: "A few hours to a few days", expertise: "Developer",
    verify: () => "Switch JavaScript off in your browser and reload the homepage, or run the check again: your text should still be there.",
    refs: [ref("Google: JavaScript SEO basics", `${G}/crawling-indexing/javascript/javascript-seo-basics`)],
  },
  facts_match: {
    category: "ai", weight: 3, severity: "medium", scope: "site", since: 4, conditional: true,
    title: "Your page code and your page give different phone numbers", pass: "Phone number matches in page and code",
    why: "Visitors read the number on the page. Google and AI tools can also read the one in your structured data. Yours don't match.",
    impact: "Customers can be given an old or wrong number, and machines are less sure which details are right.",
    steps: () => ["Decide which number customers should call.", "Change the telephone in your structured data (often in your SEO plugin's settings) to that number.", "Use the same number on your Google Business Profile and other listings."],
    code: () => `"telephone": "+COUNTRYCODE-YOUR-NUMBER"`,
    time: "15 minutes", expertise: "Website editor",
    verify: () => "Run the check again, or open the page source and search for \"telephone\".",
    refs: [ref("Google: structured data must match the page", `${G}/appearance/structured-data/sd-policies`)],
  },
  schema_errors: {
    category: "ai", weight: 3, severity: "medium", scope: "page", since: 4, conditional: true,
    title: "Broken structured data", pass: "Structured data is valid",
    why: "A block of structured data on these pages has a typing error, such as a missing comma or quote. Software then ignores the whole block.",
    impact: "Whatever that block was meant to tell Google and AI tools is lost.",
    steps: () => ["Copy the page address into the Schema Markup Validator (link below). It points to the line with the mistake.", "Fix it, or delete the block and let your SEO plugin write a new one."],
    time: "15–30 minutes", expertise: "Website editor or developer",
    verify: () => "The validator shows no errors for the page.",
    refs: [ref("Schema Markup Validator", "https://validator.schema.org/"), ref("Google: structured data introduction", `${G}/appearance/structured-data/intro-structured-data`)],
  },
  rating_unsupported: {
    category: "ai", weight: 2, severity: "medium", scope: "site", since: 4, conditional: true,
    title: "Star rating in the code isn't shown on the page", pass: "Rating in the code is shown on the page",
    why: "Google's rules say structured data must describe something visitors can see on the page. It also doesn't show stars for ratings a business publishes about itself.",
    impact: "The rating won't bring you stars in Google, and markup that breaks the rules can lead to a manual action against your rich results.",
    steps: () => ["If the rating is real, show it on the page with the source and a link, for example '4.8 from 120 Google reviews'.", "If you can't show where it comes from, remove aggregateRating from the structured data.", "Never enter a rating or review count you can't prove."],
    time: "15 minutes", expertise: "Website editor",
    verify: () => "The rating is readable on the page, or aggregateRating is gone from the page source. (If a widget loads your rating with JavaScript, we can't see it.)",
    refs: [ref("Google: review snippet rules", `${G}/appearance/structured-data/review-snippet`), ref("Google: structured data policies", `${G}/appearance/structured-data/sd-policies`)],
  },
  product_schema: {
    category: "ai", weight: 3, severity: "medium", scope: "page", since: 4, conditional: true,
    title: "Product pages don't give price and stock to machines", pass: "Product data has price and stock",
    why: "Product structured data states the price and whether an item is in stock in a form that Google and shopping assistants can read. These product pages don't have it, or it's incomplete.",
    impact: "Your products can miss Google's product results, and an assistant comparing shops may skip them.",
    steps: () => ["Switch on product structured data in your shop system or SEO plugin (Shopify themes and WooCommerce usually have it).", "Make sure each product gives name, image, price, currency and availability.", "Keep it the same as the price on the page."],
    code: () => `<script type="application/ld+json">
{ "@context": "https://schema.org", "@type": "Product", "name": "PRODUCT NAME", "image": "https://YOUR-DOMAIN.com/photo.jpg",
  "offers": { "@type": "Offer", "price": "999", "priceCurrency": "INR", "availability": "https://schema.org/InStock" } }
</script>`,
    time: "1–2 hours for the template", expertise: "Shop editor or developer",
    verify: () => "Test one product page at https://search.google.com/test/rich-results.",
    refs: [ref("Google: product structured data", `${G}/appearance/structured-data/product`)],
  },
  host_variant: {
    category: "technical", weight: 4, severity: "high", scope: "site", since: 4, conditional: true,
    title: "Your address doesn't work with and without www", pass: "Works with and without www",
    why: "People type and link to your address both ways. Both should open the same website, with one sending visitors to the other.",
    impact: "If one doesn't open, those visitors think you've closed. If both open separately, search engines see two copies of your site.",
    steps: c => c.f?.data?.to ? [`Choose one main address. Your pages' canonical tags already name ${c.f.data.to}, so use that one.`, `Redirect every address on ${c.f.data.from} permanently (301 or 308) to the same page on ${c.f.data.to}. The code below is for your host.`, `Check a few inner pages too: https://${c.f.data.from}/about should land on https://${c.f.data.to}/about.`]
      : [`In your domain's DNS settings, make sure both ${c.org} and www.${c.org} point to your website host.`, "In your hosting panel, add both names to the website and its SSL certificate.", `Choose one as the main address (this check used ${c.host}) and redirect the other to it permanently (301).`],
    code: c => (c.f?.data?.to ? hostRedirectCode(c, c.f.data.from, c.f.data.to) : null),
    time: "15–30 minutes", expertise: "Domain or hosting control panel",
    verify: c => `Type ${c.org} and www.${c.org} into a private window: both should end at the same address.`,
    refs: [ref("Google: choose one address (canonical)", `${G}/crawling-indexing/consolidate-duplicate-urls`)],
  },
  soft_404: {
    category: "technical", weight: 3, severity: "low", scope: "site", since: 4,
    title: "Missing pages don't say they're missing", pass: "Missing pages return an error",
    why: "We asked for a page that can't exist. Your server should answer 'not found' (404), so that search engines and AI tools drop dead addresses.",
    impact: "Deleted or mistyped addresses can stay in Google as empty pages, and software can't tell real pages from dead ones.",
    steps: () => ["Ask your developer or host to return HTTP status 404 for addresses that don't exist.", "Show a helpful 'page not found' page with links to your main pages.", "Redirect an old page only when there's a real replacement, not everything to the homepage."],
    time: "30 minutes", expertise: "Developer or hosting support",
    verify: c => `Open https://${c.host}/this-page-does-not-exist with your browser's developer tools on the Network tab: the status should be 404.`,
    refs: [ref("Google: soft 404 errors", `${G}/crawling-indexing/http-network-errors`)],
  },
  hreflang: {
    category: "technical", weight: 2, severity: "low", scope: "page", since: 4, conditional: true,
    title: "Mistakes in your language version tags", pass: "Language version tags are valid",
    why: "hreflang tags tell Google which language or country each version of a page is for. Google ignores them when a code is wrong or a page doesn't list itself.",
    impact: "Visitors can be shown the wrong language or country version.",
    steps: () => ["Use a language code, with a country code if you need one: en, en-IN, hi-IN. The United Kingdom is GB, not UK.", "On every version, list all versions including the page itself.", "If you have only one language, remove the tags."],
    code: c => `<link rel="alternate" hreflang="en-IN" href="https://${c.host}/">
<link rel="alternate" hreflang="hi-IN" href="https://${c.host}/hi/">
<link rel="alternate" hreflang="x-default" href="https://${c.host}/">`,
    time: "30 minutes", expertise: "Developer or SEO plugin",
    verify: () => "Run the check again.",
    refs: [ref("Google: localised versions of your pages", `${G}/specialty/international/localized-versions`)],
  },
  title_stuffed: {
    category: "onpage", weight: 2, severity: "low", scope: "page", since: 4,
    title: "The same word is repeated in a page title", pass: "No repeated words in titles",
    why: "Google's advice is to avoid keyword stuffing in titles. Repeating a word many times doesn't help and looks like spam.",
    impact: "Google may replace your title with its own, and people are less likely to click it.",
    steps: () => ["Write the title for a person: the main service, the town, then your business name.", "Give other services and areas their own pages instead of listing them all in one title."],
    code: () => "<title>SERVICE in CITY | YOUR BUSINESS NAME</title>",
    time: "10 minutes", expertise: "Business owner",
    verify: () => "Read the title aloud: each important word should come up once or twice.",
    refs: [ref("Google: title links", `${G}/appearance/title-link`)],
  },
  link_text: {
    category: "onpage", weight: 2, severity: "low", scope: "page", since: 4,
    title: "Links that only say \"Read more\" or \"Click here\"", pass: "Links say where they go",
    why: "The words of a link tell people, screen readers and search engines what the next page is about. \"Read more\" says nothing.",
    impact: "Your service pages get less help from your own links, and visitors have to guess.",
    steps: () => ["Change the words to name the page: 'Root canal treatment' or 'See our wedding menu' instead of 'Read more'.", "If the design needs a short button, add an aria-label with the full words."],
    code: () => `<a href="/root-canal">Root canal treatment: steps and cost</a>
<a href="/root-canal" aria-label="Read more about root canal treatment">Read more</a>`,
    time: "20–30 minutes", expertise: "Website editor",
    verify: () => "Read only the links on the page: each should make sense on its own.",
    refs: [ref("Google: link best practices", `${G}/crawling-indexing/links-crawlable`)],
  },
  placeholder_text: {
    category: "content", weight: 4, severity: "high", scope: "page", since: 4,
    title: "Sample text from your website template is still there", pass: "No leftover sample text",
    why: "These pages still show text that came with the theme, such as 'Lorem ipsum' or a made-up address.",
    impact: "Visitors see an unfinished website and trust it less. AI tools can repeat the made-up details as yours.",
    steps: () => ["Open each page below and search for the quoted text (Ctrl+F). It can sit in a slider, a testimonial or a hidden block.", "Replace it with your own words, or delete the block.", "Replace sample testimonials only with real ones."],
    time: "15 minutes", expertise: "Website editor",
    verify: () => "Search the page source for the quoted text: it should be gone.",
    refs: [ref("Google: creating helpful, reliable content", `${G}/fundamentals/creating-helpful-content`)],
  },
  expert_named: {
    category: "content", weight: 3, severity: "medium", scope: "site", since: 4, conditional: true,
    title: "Your experts' qualifications aren't shown", pass: "Experts' qualifications shown",
    why: "For health, legal and money matters people want to know who will treat or advise them. Google's guidance also asks whether it's clear who is behind the content and what they know about it.",
    impact: "New customers may choose someone whose qualifications they can see, and an AI assistant has nothing to tell them about yours.",
    steps: () => ["Name each professional with their qualification, registration number and years of experience.", "Give each person a short profile with a real photo, and link it from the homepage.", "Use only facts you can prove, and follow your profession's rules on advertising."],
    code: () => `<h3>Dr. FULL NAME, QUALIFICATION (for example BDS, MDS)</h3>
<p>SPECIALITY. COUNCIL NAME registration no. NUMBER. In practice since YEAR.</p>`,
    time: "30 minutes per person", expertise: "Business owner",
    verify: () => "Someone who doesn't know you can find who will see them, and their qualification, within a minute.",
    refs: [ref("Google: who, how and why", `${G}/fundamentals/creating-helpful-content`)],
  },
  article_author: {
    category: "content", weight: 2, severity: "low", scope: "page", since: 4, conditional: true,
    title: "Articles don't say who wrote them or when", pass: "Articles show author and date",
    why: "Readers judge an article by who wrote it and how old it is. Google's guidance asks whether pages carry a byline where readers would expect one.",
    impact: "Your articles look less reliable, and it's harder to tell whether the advice is still current.",
    steps: () => ["Show the writer's real name on every article, with a line about why they know the subject.", "Show the date it was published, and an 'updated' date only after a real change.", "Change an author called 'admin' to the person's name (in WordPress: Users → Profile → Display name)."],
    time: "30 minutes", expertise: "Website editor",
    verify: () => "Open an article: name and date are under the title.",
    refs: [ref("Google: creating helpful, reliable content", `${G}/fundamentals/creating-helpful-content`), ref("Google: publication dates", `${G}/appearance/publication-dates`)],
  },
  copyright_old: {
    category: "content", weight: 1, severity: "low", scope: "site", since: 4, conditional: true,
    title: "Old year in the footer", pass: "Footer year is current",
    why: "Your footer shows a copyright year from at least two years ago. It doesn't affect ranking, but visitors read it as 'nobody looks after this website'.",
    impact: "Some visitors will wonder whether you're still in business.",
    steps: () => ["Change the year in the footer, or ask your developer to make it update by itself.", "While you're there, check that prices, hours and phone numbers are still right."],
    time: "5 minutes", expertise: "Website editor",
    verify: () => "The footer shows this year.",
    refs: [],
  },
  zoom_blocked: {
    category: "ux", weight: 2, severity: "low", scope: "site", since: 4, conditional: true,
    title: "Visitors can't zoom in on their phone", pass: "Zooming allowed",
    why: "A setting on your page switches off pinch-to-zoom. People with weaker eyesight rely on it. (Some phones ignore the setting.)",
    impact: "Some visitors can't read prices, small print or photos.",
    steps: () => ["Replace the viewport tag in your page's <head> with the one below."],
    code: () => `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    time: "5 minutes", expertise: "Website editor or developer",
    verify: () => "Open the site on a phone and pinch to zoom.",
    refs: [ref("MDN: viewport meta tag", `${MDN}/HTML/Reference/Elements/meta/name/viewport`), ref("WCAG: resize text", "https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html")],
  },
  form_long: {
    category: "conversion", weight: 2, severity: "low", scope: "page", since: 4, conditional: true,
    title: "Your form asks too many questions", pass: "Forms are short",
    why: "Every extra question is work for someone who only wants to contact you, and more so on a phone.",
    impact: "Some people give up halfway, and you never hear from them.",
    steps: () => ["Keep what you need for the first reply: name, phone or email, and what they want.", "Ask the rest when you call back.", "Mark optional questions, and say what happens next, for example 'We'll call you within [time]'."],
    time: "20 minutes", expertise: "Website editor",
    verify: () => "Fill in the form on your phone: it should take under a minute.",
    refs: [ref("web.dev: learn forms", "https://web.dev/learn/forms")],
  },
  store_policies: {
    category: "conversion", weight: 3, severity: "medium", scope: "site", since: 4, conditional: true,
    title: "No returns or delivery information linked", pass: "Returns and delivery information linked",
    why: "People want to know how long delivery takes and what happens if something is wrong before they pay.",
    impact: "Careful buyers leave at the cart, and a shopping assistant can't answer 'can I send it back?'.",
    steps: () => ["Write one page each for delivery and for returns and refunds: costs, days, conditions, how to ask.", "Link both in the footer and next to the 'Buy' button.", "Say exactly what you do in practice."],
    time: "1 hour", expertise: "Shop owner",
    verify: () => "From any product page, the returns terms are one click away.",
    refs: [ref("Google: return policy structured data", `${G}/appearance/structured-data/return-policy`)],
  },
  social_empty: {
    category: "conversion", weight: 2, severity: "low", scope: "site", since: 4, conditional: true,
    title: "Social media icons that don't open your page", pass: "Social icons open your profiles",
    why: "These icons came with the website template and were never given your address. They open nothing, or the network's own homepage.",
    impact: "Visitors who want to see your work or reviews hit a dead end.",
    steps: () => ["Give each icon the full address of your own profile.", "Delete the icons of networks you don't use."],
    code: () => `<a href="https://www.instagram.com/YOUR-PROFILE" aria-label="Instagram">…</a>`,
    time: "10 minutes", expertise: "Website editor",
    verify: () => "Click every icon: each opens your own profile.",
    refs: [],
  },

  // ─── added in score version 5: basics Google and Microsoft document themselves ─
  google_index: {
    category: "technical", weight: 10, severity: "medium", scope: "site", since: 5, conditional: true,
    title: "Some of your main pages aren't in Google", pass: "Main pages are in Google",
    why: "We asked Google, through your own Search Console, whether it has your homepage and main pages. A page that isn't in Google's index can't appear in its results, AI Overviews or AI Mode.",
    impact: "No other fix helps a page in Google until Google has it.",
    steps: () => ["Open Google Search Console and paste each address below into the 'Inspect any URL' box at the top: Google gives its reason.", "Fix that reason: a noindex rule, a block in robots.txt, a redirect, or a page too thin or too similar to another one.", "Link to the page from your homepage or menu, and list it in your sitemap.", "Press 'Request indexing'. Google decides if and when to add it; it can take days or weeks."],
    time: "10 minutes per page", expertise: "Business owner, then a developer if a rule blocks it",
    verify: () => "Search Console → URL inspection says 'URL is on Google'.",
    refs: [ref("Google: page indexing report", "https://support.google.com/webmasters/answer/7440203")],
  },
  bing_copilot: {
    category: "ai", weight: 4, severity: "medium", scope: "site", since: 5,
    title: "A rule on your homepage keeps it out of Microsoft Copilot", pass: "Bing and Copilot may use your homepage",
    why: "Microsoft's Copilot answers from Bing. Bing reads the rules noarchive and nocache as 'don't use my content in Copilot', and noindex as 'leave me out'.",
    impact: "Copilot can't describe your business from your own words, or can use only your title and description.",
    steps: c => [`Remove "${c.f.data?.rule || "noarchive"}" from the homepage's robots or bingbot meta tag, or from the X-Robots-Tag header.`, "In an SEO plugin, look for a setting called 'No archive' or 'No cache'.", "If you added the rule on purpose to keep your text out of AI answers, leave it."],
    code: () => '<!-- Remove noarchive / nocache from this tag in the <head>: -->\n<meta name="robots" content="index, follow">',
    time: "10 minutes", expertise: "Website editor",
    verify: c => `View the source of https://${c.host}/ and search for "noarchive" and "nocache".`,
    refs: [ref("Bing: controlling use of your content in Copilot (then Bing Chat)", "https://blogs.bing.com/webmaster/september-2023/Announcing-new-options-for-webmasters-to-control-usage-of-their-content-in-Bing-Chat"), ref("Bing Webmaster Guidelines", "https://www.bing.com/webmasters/help/webmasters-guidelines-30fba23a")],
  },
  script_links: {
    category: "technical", weight: 4, severity: "medium", scope: "page", since: 5,
    title: "Buttons that search engines can't follow", pass: "Pages are linked with real links",
    why: "Google can only reliably follow a link when it is an <a> tag with an href. These buttons open a page with JavaScript, and nothing else on the same page links to it.",
    impact: "Google and AI crawlers may never find the pages behind these buttons, or treat them as unimportant.",
    steps: () => ["Turn each button into a normal link; it can keep the same look.", "In a page builder, set the button's 'Link' field instead of a click action."],
    code: () => `<!-- before -->\n<button onclick="location.href='/services'">Our services</button>\n<!-- after -->\n<a class="button" href="/services">Our services</a>`,
    time: "15 minutes", expertise: "Website editor or developer",
    verify: () => "Right-click the button: your browser offers 'Open link in new tab'.",
    refs: [ref("Google: make your links crawlable", `${G}/crawling-indexing/links-crawlable`)],
  },
  page_too_big: {
    category: "technical", weight: 3, severity: "medium", scope: "page", since: 5,
    title: "Pages too big for Google to read to the end", pass: "Page code within Google's reading limit",
    why: "Google Search reads the first 2 MB of a page's HTML and stops there. The usual cause is images or data pasted into the code.",
    impact: "Text, links and structured data near the end of the page don't count, and the page loads slowly on phones.",
    steps: () => ["Look for images saved inside the code (they start with data:image) and upload them as files.", "Move large blocks of styles, scripts or data into separate files.", "Split very long lists over several pages."],
    time: "1–3 hours", expertise: "Developer",
    verify: () => "In the browser's developer tools, Network tab, the first row's uncompressed size is under 2 MB.",
    refs: [ref("Google: how much Googlebot reads", "https://developers.google.com/search/blog/2026/03/crawler-blog-post")],
  },
  slow_server: {
    category: "performance", weight: 3, severity: "medium", scope: "site", since: 5,
    title: "Your server is slow to answer", pass: "Server answers quickly",
    why: "Before anything can appear, your server has to start sending the page. Up to 0.8 seconds is good; over 1.8 seconds is poor.",
    impact: "Everything else on the page waits for it, and Google crawls slow servers less.",
    steps: () => ["Turn on page caching (a caching plugin, or your host's cache).", "Use a CDN such as Cloudflare, so pages are sent from near the visitor.", "Remove slow plugins, and avoid redirects before the page.", "If it stays slow, ask your host, or move to a faster plan."],
    time: "1–2 hours", expertise: "Developer or hosting support",
    verify: () => "Test your homepage on PageSpeed Insights: Time to First Byte should be 0.8 s or less.",
    refs: [ref("web.dev: Time to First Byte", "https://web.dev/articles/ttfb")],
  },
  sitemap_dates: {
    category: "technical", weight: 2, severity: "low", scope: "site", since: 5, conditional: true,
    title: "Your sitemap doesn't say when pages changed", pass: "Sitemap says when pages changed",
    why: "Bing uses the lastmod date in a sitemap to decide which pages to read again, for search and for AI answers. Google uses it too when it's reliably accurate.",
    impact: "New prices, services and hours take longer to reach search results and AI answers.",
    steps: () => ["Let your SEO plugin or website builder make the sitemap; most add the dates for you.", "The date must be the day the page's content really changed, not the day the file was made."],
    code: c => `<url>\n  <loc>https://${c.host}/services</loc>\n  <lastmod>YYYY-MM-DD</lastmod>\n</url>`,
    time: "20 minutes", expertise: "Website editor or developer",
    verify: () => "Open your sitemap: each address has its own real date.",
    refs: [ref("Bing: sitemaps in AI-powered search", "https://blogs.bing.com/webmaster/July-2025/Keeping-Content-Discoverable-with-Sitemaps-in-AI-Powered-Search")],
  },
  favicon: {
    category: "onpage", weight: 2, severity: "low", scope: "site", since: 5,
    title: "No site icon for search results", pass: "Site icon set",
    why: "Google shows a small icon next to each result. Without yours it shows a plain globe.",
    impact: "Your listing looks less trustworthy beside competitors that show their logo.",
    steps: () => ["Make a square version of your logo, larger than 48 × 48 pixels.", "Upload it as the site icon (WordPress: Settings → General → Site Icon), or add the line below.", "Keep its address the same; Google can take weeks to show it."],
    code: () => '<link rel="icon" href="/favicon.png" sizes="96x96" type="image/png">',
    time: "10 minutes", expertise: "Website editor",
    verify: () => "The icon shows on the browser tab.",
    refs: [ref("Google: favicon in search results", `${G}/appearance/favicon-in-search`)],
  },
};

/** Presents a stored finding with its catalogue text. */
export function presentFinding(f, ctx) {
  const def = CHECKS[f.check_id] || {};
  const c = { ...ctx, f };
  const call = fn => { try { return typeof fn === "function" ? fn(c) : fn ?? null; } catch { return null; } };
  // Reports saved before this wording changed said "none" for a missing record, which is also a valid DMARC policy.
  const missing = f.evidence?.actual === "none" && { dmarc: "No DMARC record published", spf: "No SPF record published" }[f.check_id];
  return {
    ...f, ...(missing && { evidence: { ...f.evidence, actual: missing, ...(f.check_id === "dmarc" && { expected: "One TXT record that starts with v=DMARC1" }) } }),
    category_label: CATEGORIES[f.category]?.label || f.category,
    why: def.why || null,
    impact: def.impact || null,
    steps: call(def.steps) || [],
    code: call(def.code),
    code_label: def.code_label || null,
    time: call(def.time) || null,
    expertise: def.expertise || null,
    verify: call(def.verify),
    refs: def.refs || [],
    opportunity: !!def.opportunity,
    ...evidenceFor(f.check_id, f.category),
  };
}
