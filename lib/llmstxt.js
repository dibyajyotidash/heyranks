/**
 * Free llms.txt generator (/llms-txt-generator → POST /api/tools/llms-txt).
 *
 * Builds a draft llms.txt from what the site already says about itself: the homepage's name, description and
 * business details (schema.org JSON-LD), and the titles and descriptions of its most useful pages (from the
 * homepage menu and the sitemap). No AI is used, nothing is invented, and nothing about the site is stored.
 * Where something is missing, the draft says [write this] instead of guessing.
 *
 * Format (https://llmstxt.org/): one H1 with the name, a blockquote summary, optional details, then H2
 * sections of Markdown links; links in a section called "Optional" may be skipped by tools short on space.
 */
import { fetchPublic } from "./net.js";
import { extractPage, parseRobots, robotsAllows, normalizeUrl, sameSite, isCrawlable } from "./crawler.js";
import { discoverSitemap } from "./scan.js";
import { AI_BOTS } from "./analysis.js";

const MAX_PAGES = 10;
const MAX_OPTIONAL = 4;
const PAGE_MS = 6000;
const BUDGET_MS = 20_000;

/** A failure the visitor should see (the API answers 422 with this message). */
export class DraftError extends Error {}

// Pages nobody wants an AI tool to read first: logins, carts, search, archives, feeds, files.
const SKIP = /\/(wp-admin|wp-login|wp-json|login|log-in|signin|sign-in|signup|sign-up|register|cart|basket|checkout|account|my-account|admin|search|tag|tags|category|categories|author|feed|rss|amp|page\/\d+)(\/|$)|\.(xml|json|txt|pdf|zip|jpe?g|png|gif|webp|svg|mp4|mp3)$/i;
// Useful but skippable: listed under "Optional".
const OPTIONAL = /\/(privacy|privacy-policy|terms|terms-of-service|terms-and-conditions|tos|refunds?|refund-policy|returns|shipping|cookies?|cookie-policy|disclaimer|legal|imprint|careers|jobs|sitemap)(\/|\.html?)?$/i;
// What a reader (or an AI tool) usually wants first.
const PRIORITY = [
  [/\/(about|about-us|who-we-are|our-story|company|why-us)(\/|$)/i, 10],
  [/\/(services?|our-services|products?|shop|store|solutions?|treatments?|menu|courses?|programs?|programmes?|features?|what-we-do)(\/|$)/i, 9],
  [/\/(pricing|prices|plans|fees|rates|packages)(\/|$)/i, 9],
  [/\/(contact|contact-us|locations?|find-us|branches|visit|book|booking|appointments?)(\/|$)/i, 8],
  [/\/(faqs?|help|support|how-it-works)(\/|$)/i, 7],
  [/\/(team|our-team|doctors|staff|people|founders?)(\/|$)/i, 6],
  [/\/(reviews|testimonials|case-studies|portfolio|gallery|work|clients)(\/|$)/i, 5],
  [/\/(blog|news|articles|resources|guides)\/?$/i, 4],
];

const SEPARATORS = /\s+[|–—·:-]\s+/;
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : t; };
const mdText = s => String(s || "").replace(/[[\]]/g, m => (m === "[" ? "(" : ")")).replace(/\s+/g, " ").trim();
const pathOf = u => { try { return new URL(u).pathname; } catch { return "/"; } };
const depth = u => pathOf(u).split("/").filter(Boolean).length;

/** Business facts from schema.org JSON-LD: name, phone, email, address, area served. */
export function businessFacts(html) {
  const out = { name: null, telephone: null, email: null, address: null, area: null };
  const ORG = /Organization|LocalBusiness|Store|Restaurant|Dentist|Physician|MedicalClinic|Hospital|School|EducationalOrganization|Hotel|LegalService|ProfessionalService|AutomotiveBusiness|HealthAndBeautyBusiness|HomeAndConstructionBusiness|RealEstateAgent|FinancialService|SoftwareApplication|WebSite/;
  const walk = (n, d = 0) => {
    if (!n || typeof n !== "object" || d > 6) return;
    if (Array.isArray(n)) return n.forEach(x => walk(x, d + 1));
    const types = [].concat(n["@type"] || []).map(String);
    if (types.some(t => ORG.test(t))) {
      const isSite = types.every(t => t === "WebSite");
      if (!out.name && typeof n.name === "string" && !isSite) out.name = n.name;
      if (!out.telephone && typeof n.telephone === "string") out.telephone = n.telephone;
      if (!out.email && typeof n.email === "string") out.email = n.email.replace(/^mailto:/i, "");
      const a = n.address;
      if (!out.address && a) out.address = typeof a === "string" ? a
        : [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, typeof a.addressCountry === "string" ? a.addressCountry : a.addressCountry?.name].filter(x => typeof x === "string" && x.trim()).join(", ") || null;
      const area = n.areaServed;
      if (!out.area && area) out.area = [].concat(area).map(x => (typeof x === "string" ? x : x?.name)).filter(Boolean).slice(0, 5).join(", ") || null;
    }
    for (const k of ["@graph", "mainEntity", "publisher", "provider", "author"]) if (n[k]) walk(n[k], d + 1);
  };
  for (const m of String(html).matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1].trim())); } catch { /* invalid JSON-LD is reported by the scan, not here */ }
  }
  for (const k of Object.keys(out)) if (out[k]) out[k] = clip(out[k], 160);
  return out;
}

/** The site's name: og:site_name, else its schema.org name, else the part of the title that isn't a slogan. */
export function siteName(page, facts, host) {
  const og = page.og?.site_name?.trim();
  if (og) return clip(og, 80);
  if (facts.name) return facts.name;
  const parts = String(page.title || "").split(SEPARATORS).map(s => s.trim()).filter(s => s && !/^(home|homepage|welcome)$/i.test(s));
  if (parts.length > 1) return clip(parts.reduce((a, b) => (b.length < a.length ? b : a)), 80);
  if (parts.length === 1 && parts[0].length <= 40) return parts[0];
  return host.replace(/^www\./, "");
}

/** A page title without the site name repeated in it ("Pricing | Acme" → "Pricing"). */
export function cleanTitle(title, name) {
  const parts = String(title || "").split(SEPARATORS).map(s => s.trim()).filter(Boolean);
  const kept = parts.filter(p => p.toLowerCase() !== String(name).toLowerCase());
  return mdText(clip((kept.length ? kept : parts).join(" – "), 90));
}

/** Which links to list: menu links first (they have the site's own wording), then the sitemap. */
export function pickPages(homeUrl, menuLinks, sitemapUrls) {
  const home = new URL(homeUrl), seen = new Map();
  const add = (raw, text, fromMenu) => {
    const abs = normalizeUrl(raw, homeUrl);
    if (!abs || !sameSite(abs, home.hostname) || !isCrawlable(abs)) return;
    const u = new URL(abs); u.hash = ""; u.search = "";
    const key = u.toString().replace(/\/$/, "");
    if (u.pathname === "/" || key === home.origin || SKIP.test(u.pathname) || seen.has(key)) return;
    const pri = PRIORITY.find(([re]) => re.test(u.pathname))?.[1] || 0;
    seen.set(key, { url: u.toString(), text: clip(text, 80) || null, score: pri * 3 + (fromMenu ? 4 : 0) - depth(u.toString()) * 2, optional: OPTIONAL.test(u.pathname) });
  };
  for (const l of menuLinks) add(l.url, l.text, true);
  for (const u of sitemapUrls.slice(0, 400)) add(u, null, false);
  const all = [...seen.values()].sort((a, b) => b.score - a.score);
  return { main: all.filter(p => !p.optional).slice(0, MAX_PAGES), optional: all.filter(p => p.optional).slice(0, MAX_OPTIONAL) };
}

/** The llms.txt text. `pages` / `optional`: { url, title, description }. */
export function buildLlmsTxt({ name, summary, facts, origin, pages, optional }) {
  const lines = [`# ${mdText(name)}`, "", `> ${summary ? mdText(summary) : "[Write one or two sentences: what you do, who it's for, and where.]"}`, ""];
  const details = [
    // No full stops: one after an email address or a phone number reads as part of it.
    facts.area && `Serves: ${facts.area}`, facts.address && `Address: ${facts.address}`,
    facts.telephone && `Phone: ${facts.telephone}`, facts.email && `Email: ${facts.email}`, `Website: ${origin}/`,
  ].filter(Boolean);
  lines.push(details.join("\n"), "");
  const item = p => `- [${p.title}](${p.url})${p.description ? `: ${mdText(p.description)}` : ""}`;
  lines.push("## Key pages", "");
  lines.push(...(pages.length ? pages.map(item) : ["- [Page name](https://example.com/page): [what someone finds on this page]"]), "");
  if (optional.length) lines.push("## Optional", "", ...optional.map(item), "");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

/**
 * Reads the site and returns { host, origin, draft, existing, pages, notes }. `existing` is the site's current
 * llms.txt, if it has one. Throws DraftError when the homepage can't be read.
 */
export async function draftLlmsTxt(hostname, { now = Date.now } = {}) {
  const started = now();
  const home = await fetchPublic(`https://${hostname}/`, 10_000);
  if (!home.ok || !home.text) {
    const why = home.status ? `it answered with HTTP ${home.status}` : home.error === "dns" ? "the address doesn't resolve" : home.error === "timeout" ? "it didn't answer in time" : "it couldn't be reached";
    throw new DraftError(`We couldn't read ${hostname}'s homepage (${why}). You can still write your llms.txt by hand with the template below.`);
  }
  const homeUrl = home.finalUrl;
  const origin = new URL(homeUrl).origin, host = new URL(homeUrl).hostname;
  const page = extractPage(home.text, homeUrl);
  const facts = businessFacts(home.text);
  const name = siteName(page, facts, host);
  const summary = clip(page.description || page.og?.description || "", 300) || null;

  const [robotsRes, llmsRes] = await Promise.all([fetchPublic(`${origin}/robots.txt`, 6000), fetchPublic(`${origin}/llms.txt`, 6000)]);
  const robots = robotsRes.ok && robotsRes.text && !/^\s*</.test(robotsRes.text) ? parseRobots(robotsRes.text) : null;
  const existing = llmsRes.ok && llmsRes.text.trim().length > 20 && !/^\s*<(!doctype|html|head|body)/i.test(llmsRes.text) ? llmsRes.text.slice(0, 20_000) : null;
  const sitemap = await discoverSitemap(origin, host, robots).catch(() => ({ urls: [] }));

  const picked = pickPages(homeUrl, page.links?.internal || [], sitemap.urls || []);
  // Each page's own title and description, within a time budget. A page we can't read keeps its menu wording.
  const read = async p => {
    if (now() - started > BUDGET_MS) return null;
    const r = await fetchPublic(p.url, PAGE_MS);
    if (!r.ok || !r.text) return p.text ? { url: p.url, title: mdText(p.text), description: null } : null;
    const x = extractPage(r.text, r.finalUrl);
    if (x.noindex) return null;
    const title = cleanTitle(x.title || x.headings?.find(h => h.level === 1)?.text || p.text || pathOf(p.url), name);
    return { url: r.finalUrl || p.url, title, description: x.description ? clip(x.description, 160) : null };
  };
  const pages = (await mapLimit(picked.main, 4, read)).filter(Boolean);
  const optional = picked.optional.map(p => ({ url: p.url, title: mdText(p.text || pathOf(p.url).split("/").filter(Boolean).pop().replace(/[-_]/g, " ").replace(/\.html?$/, "").replace(/^./, c => c.toUpperCase())), description: null }));

  const notes = [];
  if (existing) notes.push("You already have an llms.txt (shown below). Compare before you replace it.");
  if (!summary) notes.push("Your homepage has no meta description, so the summary line needs writing by hand.");
  if (pages.length < 3) notes.push("We found only a few pages to list. Add your most useful pages by hand.");
  const blocked = robots ? AI_BOTS.filter(b => !robotsAllows(robots, b, "/")) : [];
  if (blocked.length) notes.push(`Your robots.txt blocks ${blocked.join(", ")}. That matters far more than llms.txt: those AI tools can't read your site at all.`);

  return {
    host, origin, existing, notes,
    pages: pages.map(p => p.url),
    draft: buildLlmsTxt({ name, summary, facts, origin, pages, optional }),
    sources: { menu_links: (page.links?.internal || []).length, sitemap_urls: (sitemap.urls || []).length, pages_read: pages.length },
  };
}
