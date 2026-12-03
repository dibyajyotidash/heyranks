/**
 * The free check's "What anyone can find out about <site>" panel. Everything comes from public sources: the site's
 * own pages (the homepage plus up to MAX_PAGES it links to, contact, location, about and legal pages first), the
 * domain's public registration record (registry, then registrar), DNS, the network the server's address belongs to
 * (Team Cymru's public IP-to-network data, asked over DNS) and the TLS certificate. It runs while the speed test does,
 * so the check takes no longer, and none of it is stored.
 *
 * Left out on purpose: email addresses a site hides from bots (Cloudflare email protection stays hidden, we only
 * count them); people's details beyond a founder the site names in its own structured data; and the domain owner's
 * name, email, phone and street, even where a registrar publishes them (only an organisation, state and country).
 * Page HTML is untrusted: it's only parsed into plain strings here, and the page escapes everything it shows.
 */
import { fetchPublic, isIpLiteral } from "./net.js";
import { attrs, decodeEntities, normalizeUrl, sameSite, isCrawlable, robotsAllows, parseRobots, CRAWLER_TOKEN } from "./crawler.js";
import { dnsQuery, txtValue, organizationalDomain, registrantFromRdap } from "./domain.js";

export const MAX_PAGES = 8;
const PAGE_MS = 7000, PAGES_BUDGET_MS = 16000, PARALLEL = 4, REGISTRAR_MS = 6000;
const LIST = 8; // most items of one kind we keep

const clean = s => decodeEntities(String(s ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const text = (v, max = 200) => (typeof v === "string" ? clean(v).slice(0, max) || null : typeof v === "number" ? String(v) : null);
const list = v => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const pathOf = u => { try { const x = new URL(u); return x.pathname + x.search; } catch { return String(u); } };

// ─── Indian registration numbers ──────────────────────────────────────────────

const GST_STATES = { "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
  "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
  "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman & Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh" };
const CIN_STATES = { AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CT: "Chhattisgarh", CH: "Chandigarh",
  DL: "Delhi", GA: "Goa", GJ: "Gujarat", HR: "Haryana", HP: "Himachal Pradesh", JK: "Jammu & Kashmir", JH: "Jharkhand", KA: "Karnataka",
  KL: "Kerala", MP: "Madhya Pradesh", MH: "Maharashtra", MN: "Manipur", ML: "Meghalaya", MZ: "Mizoram", NL: "Nagaland", OR: "Odisha",
  PB: "Punjab", PY: "Puducherry", RJ: "Rajasthan", SK: "Sikkim", TN: "Tamil Nadu", TG: "Telangana", TR: "Tripura", UP: "Uttar Pradesh",
  UR: "Uttarakhand", WB: "West Bengal", AN: "Andaman & Nicobar Islands", DN: "Dadra & Nagar Haveli", DD: "Daman & Diu", LD: "Lakshadweep" };
const CIN_TYPES = { PTC: "Private limited company", PLC: "Public limited company", OPC: "One person company", NPL: "Not-for-profit (Section 8) company",
  FTC: "Subsidiary of a foreign company", FLC: "Public subsidiary of a foreign company", GOI: "Government of India company", SGC: "State government company" };

/** Registration numbers printed on a page, with what each one tells about the business. */
function registrations(pageText) {
  const out = [];
  const seen = new Set();
  const push = (label, value, detail = null) => { if (!seen.has(value)) { seen.add(value); out.push({ label, value, detail }); } };
  for (const m of pageText.matchAll(/\b(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi)) {
    const state = GST_STATES[m[1]];
    push("GSTIN", m[0].toUpperCase(), state ? `registered in ${state}` : null);
  }
  for (const m of pageText.matchAll(/\b([LU])\d{5}([A-Z]{2})(\d{4})([A-Z]{3})\d{6}\b/g)) {
    const year = Number(m[3]);
    if (year < 1850 || year > new Date().getUTCFullYear()) continue;
    const parts = [CIN_TYPES[m[4]] || "Company", `incorporated ${year}`, CIN_STATES[m[2]] ? `in ${CIN_STATES[m[2]]}` : null, m[1] === "L" ? "listed" : null];
    push("CIN", m[0], parts.filter(Boolean).join(", "));
  }
  for (const m of pageText.matchAll(/\bLLPIN\s*(?:no\.?|number)?\s*[:\-]?\s*([A-Z]{3}-\d{4})\b/gi)) push("LLPIN", m[1].toUpperCase(), "Limited liability partnership");
  for (const m of pageText.matchAll(/\bUDYAM-[A-Z]{2}-\d{2}-\d{7}\b/gi)) push("Udyam", m[0].toUpperCase(), "MSME registration");
  for (const m of pageText.matchAll(/\bFSSAI\b[^0-9]{0,40}(\d{14})\b/gi)) push("FSSAI", m[1], "Food licence");
  return out.slice(0, LIST);
}

// ─── phones, emails, addresses ────────────────────────────────────────────────

/** Comparable form of a phone number: its last 10 digits (country code and trunk 0 don't make it a different number). */
export const phoneKey = raw => { const d = String(raw).replace(/\D/g, ""); return d.length >= 7 && d.length <= 15 ? d.slice(-10) : null; };
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/i;
const PLACEHOLDER_EMAIL = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|org|net)|domain\.com|email\.com|company\.com|your(?:domain|site|company|business|email|website)\.[a-z.]+|sentry\.io|wixpress\.com)$|\.(?:png|jpe?g|gif|webp|svg|css|js)$/i;
const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|rediffmail|icloud|aol|protonmail|zoho)\.[a-z.]+$/i;
const PHONE_TEXT = [
  /\+\d{1,3}[\s.-]?\(?\d{1,5}\)?(?:[\s.-]?\d{2,5}){1,4}/g, // international, written with +
  /(?<![\d+])(?:(?:91|0)[\s-]?)?(?:[6-9]\d{4}[\s-]?\d{5}|[6-9]\d{2}[\s-]?\d{3}[\s-]?\d{4})(?!\d)/g, // Indian mobile
  /(?<![\d+])0\d{2,4}[\s-]\d{6,8}(?!\d)/g, // Indian landline with STD code
  /(?<!\d)1800[\s-]?\d{3}[\s-]?\d{3,4}(?!\d)/g, // toll-free
];
const ADDRESS_WORD = /\b(road|rd|street|st|nagar|colony|sector|plot|floor|flr|building|bldg|lane|marg|chowk|market|complex|tower|near|opp|opposite|dist|district|pin|pincode|post|layout|cross|main|block|phase|vihar|enclave|apartment|apt|house|shop|unit|suite|avenue|ave|bazar|bazaar|india|po|ps)\b\.?/i;
const ADDRESS_LABEL = /^(?:(?:our |clinic |office |store |shop )?address|(?:head|registered|corporate|branch) office|office|visit us|find us|reach us|location|locate us)\s*[:\-–]?\s*/i;
const PIN = /\b[1-9]\d{2}\s?\d{3}\b/;

/** Street addresses in the page: lines with an Indian PIN code that read like an address (joined with up to 2 lines before). */
function textAddresses(segments) {
  const out = [];
  for (let i = 0; i < segments.length && out.length < LIST; i++) {
    let seg = segments[i];
    for (const re of PHONE_TEXT) seg = seg.replace(re, " ");
    if (!PIN.test(seg) || seg.length > 220) continue;
    for (let k = 0; k <= 2 && i - k >= 0; k++) {
      const parts = segments.slice(i - k, i + 1);
      if (k > 0 && (parts[0].length > 120 || /@|https?:/.test(parts[0]) || PHONE_TEXT.some(re => new RegExp(re.source).test(parts[0])))) break;
      const joined = parts.map(p => p.replace(ADDRESS_LABEL, "")).filter(Boolean).join(", ").replace(/\s*,\s*,\s*/g, ", ");
      if (joined.length > 220) break;
      if (ADDRESS_WORD.test(joined) || (joined.match(/,/g) || []).length >= 2) { out.push(joined.replace(/[\s,;:–-]+$/, "")); break; }
    }
  }
  return out;
}
// Two spellings of one address ("Plot No. 756, …, 751024, IN" and "756, …, Odisha 751024, India") share a PIN code.
const addressKey = a => { const pin = a.match(PIN)?.[0]; return pin ? `pin:${pin.replace(/\s/g, "")}` : a.toLowerCase().replace(/[^a-z0-9]/g, ""); };

// ─── structured data ──────────────────────────────────────────────────────────

const IDENTITY = /Organization|LocalBusiness|Corporation|Store|Restaurant|Dentist|Physician|Medical|Clinic|Hospital|LegalService|Attorney|ProfessionalService|Business|Establishment|Hotel|School|NGO|Agency|Salon|Spa|Cafe|Bakery|Pharmacy|Gym|Contractor/;
const isIdentity = t => IDENTITY.test(t) && !/(Page|Event|Condition|Procedure|Audience|Application|Offer|Specification|Test|Therapy)$/.test(t);
const DAYS = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun", publicholidays: "Holidays" };

function formatAddress(a) {
  if (typeof a === "string") return text(a, 220);
  if (!a || typeof a !== "object") return null;
  const country = typeof a.addressCountry === "object" ? a.addressCountry?.name : a.addressCountry;
  const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, country].map(x => text(x, 120)).filter(Boolean);
  return parts.length ? parts.join(", ").slice(0, 220) : null;
}

function formatHours(n) {
  const out = list(n.openingHours).map(h => text(h, 80)).filter(Boolean);
  for (const s of list(n.openingHoursSpecification)) {
    if (!s || typeof s !== "object") continue;
    const days = list(s.dayOfWeek).map(d => DAYS[String(d).split("/").pop().toLowerCase()] || text(String(d).split("/").pop(), 12)).filter(Boolean);
    const opens = text(s.opens, 8), closes = text(s.closes, 8);
    if (days.length && opens && closes) out.push(`${days.join(", ")} ${opens}–${closes}`);
  }
  return out;
}

/** Business identity from the page's JSON-LD: every Organization / LocalBusiness node, nested ones included. */
function structuredIdentity(html) {
  const id = { names: [], legal_names: [], phones: [], emails: [], addresses: [], hours: [], same_as: [], founders: [], founded: null,
    rating: null, geo: null, ids: [], maps: [], price_range: null };
  const take = n => {
    id.names.push(text(n.name, 120));
    id.legal_names.push(text(n.legalName, 120));
    for (const c of [n, ...list(n.contactPoint)]) {
      if (!c || typeof c !== "object") continue;
      id.phones.push(...list(c.telephone).map(t => text(t, 30)));
      id.emails.push(...list(c.email).map(e => text(String(e).replace(/^mailto:/i, ""), 120)));
    }
    for (const a of [...list(n.address), ...list(n.location).map(l => l?.address)]) id.addresses.push(formatAddress(a));
    id.hours.push(...formatHours(n));
    id.same_as.push(...list(n.sameAs).filter(s => typeof s === "string"));
    id.founders.push(...list(n.founder).map(f => text(typeof f === "string" ? f : f?.name, 80)));
    id.founded ||= text(n.foundingDate, 20);
    const r = n.aggregateRating;
    if (!id.rating && r && typeof r === "object" && r.ratingValue != null) id.rating = { value: text(String(r.ratingValue), 6), count: text(String(r.reviewCount ?? r.ratingCount ?? ""), 10) || null };
    const g = n.geo;
    if (!id.geo && g && typeof g === "object" && Number.isFinite(Number(g.latitude)) && Number.isFinite(Number(g.longitude))) id.geo = { lat: Number(g.latitude), lng: Number(g.longitude) };
    for (const x of [...list(n.taxID).map(v => ({ propertyID: "Tax ID", value: v })), ...list(n.vatID).map(v => ({ propertyID: "VAT ID", value: v })), ...list(n.identifier)]) {
      const value = typeof x === "string" ? text(x, 60) : text(String(x?.value ?? ""), 60);
      if (value) id.ids.push({ label: typeof x === "object" ? text(x.propertyID, 40) || "Identifier" : "Identifier", value });
    }
    id.maps.push(...list(n.hasMap).filter(s => typeof s === "string"));
    id.price_range ||= text(n.priceRange, 20);
  };
  for (const m of String(html).matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const walk = (n, depth) => {
      if (!n || typeof n !== "object" || depth > 8) return;
      if (Array.isArray(n)) return n.slice(0, 50).forEach(x => walk(x, depth + 1));
      if (list(n["@type"]).map(String).some(isIdentity)) take(n);
      for (const v of Object.values(n)) if (v && typeof v === "object") walk(v, depth + 1);
    };
    walk(data, 0);
  }
  for (const k of ["names", "legal_names", "phones", "emails", "addresses", "hours", "founders"]) id[k] = [...new Set(id[k].filter(Boolean))].slice(0, LIST);
  id.same_as = [...new Set(id.same_as)].slice(0, 20);
  return id;
}

// ─── profiles and maps ────────────────────────────────────────────────────────

const NETWORKS = [
  ["Facebook", /(^|\.)(facebook|fb)\.com$/], ["Instagram", /(^|\.)instagram\.com$/], ["LinkedIn", /(^|\.)linkedin\.com$/],
  ["X (Twitter)", /(^|\.)(twitter|x)\.com$/], ["YouTube", /(^|\.)(youtube\.com|youtu\.be)$/], ["Pinterest", /(^|\.)pinterest\.[a-z.]+$/],
  ["Threads", /(^|\.)threads\.(net|com)$/], ["TikTok", /(^|\.)tiktok\.com$/], ["Telegram", /^(t|telegram)\.me$/],
  ["Justdial", /(^|\.)justdial\.com$/], ["IndiaMART", /(^|\.)indiamart\.com$/], ["Zomato", /(^|\.)zomato\.com$/], ["Swiggy", /(^|\.)swiggy\.com$/],
  ["Practo", /(^|\.)practo\.com$/], ["Tripadvisor", /(^|\.)tripadvisor\.[a-z.]+$/], ["Yelp", /(^|\.)yelp\.[a-z.]+$/],
  ["Google Play", /^play\.google\.com$/], ["App Store", /^apps\.apple\.com$/], ["GitHub", /^github\.com$/], ["Medium", /(^|\.)medium\.com$/],
  ["Crunchbase", /(^|\.)crunchbase\.com$/], ["Glassdoor", /(^|\.)glassdoor\.[a-z.]+$/], ["Trustpilot", /(^|\.)trustpilot\.com$/],
];
const NOT_A_PROFILE = /^\/(sharer|share|intent|dialog|plugins|sharearticle|embed|tr|login|policies|privacy|legal|help|terms|watch|shorts|hashtag|search)\b/i;
const isMapsUrl = u => /^(g\.page|maps\.app\.goo\.gl|business\.google\.com)$/.test(u.hostname) || (u.hostname === "goo.gl" && u.pathname.startsWith("/maps"))
  || (/^(www\.)?google\.[a-z.]+$/.test(u.hostname) && u.pathname.startsWith("/maps")) || /^maps\.google\.[a-z.]+$/.test(u.hostname)
  || (u.hostname === "g.co" && u.pathname.startsWith("/kgs"));

function classifyLink(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (isMapsUrl(u)) return { kind: "maps", url: u.toString() };
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|in|[a-z]{2}-[a-z]{2})\./, "");
  const net = NETWORKS.find(([, re]) => re.test(host));
  if (!net || u.pathname.replace(/\/+$/, "") === "" || NOT_A_PROFILE.test(u.pathname)) return null;
  u.hash = "";
  if (net[0] !== "Facebook" || !u.pathname.startsWith("/profile.php")) u.search = ""; // keep ?id= for numeric Facebook pages only
  return { kind: "profile", network: net[0], url: u.toString() };
}

// ─── one page ─────────────────────────────────────────────────────────────────

/** Everything one page reveals about the business behind it. `url` is the page's final URL. */
export function extractIdentity(html, url) {
  const h = String(html || "");
  const head = h.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || "";
  const meta = (attr, val) => [...head.matchAll(/<meta\b([^>]*)>/gi)].map(m => attrs(m[1])).find(m => (m[attr] || "").toLowerCase() === val)?.content;
  const body = h.replace(/<!--[\s\S]*?-->/g, " ").replace(/<head\b[\s\S]*?<\/head>/i, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ");
  const anchors = [...body.matchAll(/<a\b([^>]*)>/gi)].slice(0, 800).map(m => attrs(m[1]).href || "").filter(Boolean);
  const segments = body.split(/<(?:br|\/?(?:p|div|li|address|td|th|tr|h[1-6]|footer|header|section|article|ul|ol|dd|dt))\b[^>]*>/i).map(clean).filter(Boolean).slice(0, 4000);
  const pageText = segments.join(" \n ");
  const ld = structuredIdentity(h);

  const phones = [];
  const addPhone = (raw, schema) => {
    const display = String(raw).replace(/[^\d+()\s.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 25);
    const key = phoneKey(display);
    if (key) phones.push({ display, key, schema });
  };
  for (const t of ld.phones) addPhone(t, true);
  for (const a of anchors) if (/^tel:/i.test(a)) { let raw = a.slice(4); try { raw = decodeURIComponent(raw); } catch { /* keep as is */ } addPhone(raw, false); }
  for (const re of PHONE_TEXT) for (const m of pageText.matchAll(re)) addPhone(m[0], false);

  const emails = [];
  const addEmail = (raw, schema) => { const e = String(raw).trim().toLowerCase(); if (EMAIL.test(e) && !PLACEHOLDER_EMAIL.test(e)) emails.push({ value: e, schema }); };
  for (const e of ld.emails) addEmail(e, true);
  for (const a of anchors) if (/^mailto:/i.test(a)) { let raw = a.slice(7).split("?")[0]; try { raw = decodeURIComponent(raw); } catch { /* keep */ } raw.split(",").forEach(e => addEmail(e, false)); }
  for (const m of pageText.matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}\b/gi)) addEmail(m[0], false);
  const hidden = new Set([...h.matchAll(/data-cfemail=["']?([0-9a-f]+)|\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi)].map(m => m[1] || m[2]));

  const whatsapp = [];
  for (const a of anchors) {
    const m = a.match(/(?:wa\.me\/|whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=|whatsapp:\/\/send\?(?:[^#]*&)?phone=)\+?(\d{7,15})/i);
    if (m) whatsapp.push(m[1]);
  }

  const profiles = [], maps = [];
  for (const href of [...anchors.map(a => normalizeUrl(a, url)).filter(Boolean), ...ld.same_as, ...ld.maps]) {
    const c = classifyLink(href);
    if (c?.kind === "profile") profiles.push({ network: c.network, url: c.url });
    if (c?.kind === "maps") maps.push(c.url);
  }

  const addresses = [...ld.addresses.map(value => ({ value, schema: true })),
    ...[...body.matchAll(/<address\b[^>]*>([\s\S]*?)<\/address>/gi)].map(m => clean(m[1].replace(/<br\b[^>]*>/gi, ", "))).filter(a => a.length >= 10 && a.length <= 220 && /\d/.test(a)).map(value => ({ value, schema: false })),
    ...textAddresses(segments).map(value => ({ value, schema: false }))];

  // The footer's "© 2021 Name" line, and a "Website by …" credit (usually the web designer).
  let copyright = null;
  for (const m of pageText.matchAll(/(©|\(c\)|copyright)\s*(?:©\s*)?(?:((?:19|20)\d{2})\s*(?:[-–—]\s*((?:19|20)\d{2}))?)?\s*,?\s*([^|•·©\n]{0,100})/gi)) {
    let holder = m[4].split(/\b(?:all rights|powered by|designed by|developed by|made with|site by|website by|privacy|terms)\b|[.|]/i)[0];
    const inHolder = holder.match(/\b((?:19|20)\d{2})\b/);
    holder = holder.replace(/\b(?:19|20)\d{2}\b/g, "").replace(/^[\s,:–-]+|[\s,:–-]+$/g, "").trim();
    const year = Number(m[3] || m[2] || inHolder?.[1]) || null;
    if (year && (year < 1990 || year > new Date().getUTCFullYear() + 1)) continue;
    // The word "copyright" alone also appears in sentences ("copyright policy"); only the symbol or a year makes a notice.
    if (!year && m[1].toLowerCase() === "copyright") continue;
    if (year || /[a-z]{2}/i.test(holder)) copyright = { year, holder: /[a-z]{2}/i.test(holder) ? holder.slice(0, 60) : null };
  }
  let credit = pageText.slice(-3000).match(/\b(?:website|site|web ?design(?:ed)?|designed(?: and developed| & developed)?|developed|crafted|maintained|made)\s+by\s*:?\s*([A-Z0-9][\w&.'’ -]{1,40}?)(?=\s*(?:$|\n|[|•·©,]|\.\s|all rights|privacy|terms))/i)?.[1]?.trim() || null;
  if (credit) credit = credit.replace(/[\s.,|–-]+$/, "").trim();
  if (credit && (/^(our|the|a|an|us|you|we|my|your|his|her|their|in|with|for|love|hand)\b/i.test(credit) || credit.split(/\s+/).length > 5)) credit = null;

  return {
    url,
    site_name: text(meta("property", "og:site_name"), 80),
    generator: text(meta("name", "generator"), 80),
    names: ld.names, legal_names: ld.legal_names, hours: ld.hours, founders: ld.founders, founded: ld.founded, rating: ld.rating,
    geo: ld.geo, price_range: ld.price_range,
    phones: dedupe(phones, p => p.key),
    emails: dedupe(emails, e => e.value),
    hidden_emails: hidden.size,
    whatsapp: [...new Set(whatsapp)].slice(0, LIST),
    profiles: dedupe(profiles, p => p.url.toLowerCase().replace(/\/+$/, "")),
    maps: [...new Set(maps)].slice(0, 3),
    maps_embed: /<iframe\b[^>]*src=["'][^"']*(google\.[a-z.]+\/maps|maps\.google\.)/i.test(h),
    addresses: dedupe(addresses, a => addressKey(a.value)),
    registrations: [...registrations(pageText), ...ld.ids.map(x => ({ label: x.label, value: x.value, detail: null }))].slice(0, LIST),
    copyright, credit,
  };
}

/** Keeps the first of each key; an item found in structured data marks the kept one as in structured data too. */
function dedupe(items, key) {
  const m = new Map();
  for (const it of items) {
    const k = key(it);
    if (!k) continue;
    if (m.has(k)) { if (it.schema) m.get(k).schema = true; continue; }
    m.set(k, { ...it });
  }
  return [...m.values()].slice(0, LIST);
}

// ─── which pages to read ──────────────────────────────────────────────────────

const PAGE_KINDS = [
  ["contact", 100, /contact|get-?in-?touch|reach-?us|enquir|inquir|find-?us|visit-?us|directions|appointment/i],
  ["locations", 90, /locations?\b|branch|our-(clinics|stores|outlets|offices)|store-?locator|outlets/i],
  ["about", 80, /about|who-?we-?are|our-?story|company|profile|overview/i],
  ["legal", 60, /terms|privacy|legal|imprint|impressum|disclaimer|refund|cancellation|shipping-?polic/i],
  ["team", 40, /team|doctors?|staff|leadership|founders?|management/i],
];
const SKIP_PAGE = /(^|\/)(login|log-in|logout|signin|sign-in|signup|sign-up|register|cart|checkout|basket|account|my-account|wp-admin|wp-login\.php|feed|search)(\/|$|\?)/i;

/**
 * The pages most likely to carry business details, from the homepage's own links: contact, locations, about and
 * legal pages first, then other short links. Same site only, robots.txt rules for our crawler respected.
 * When the homepage links to no contact or about page (sites built with JavaScript often don't), the usual
 * addresses are tried.
 */
export function pickPages(html, baseUrl, host, robots, max = MAX_PAGES) {
  const base = new URL(baseUrl);
  const found = new Map(), kinds = new Set();
  const consider = (href, guess = 0) => {
    const u = normalizeUrl(href, baseUrl);
    if (!u || !sameSite(u, host) || !isCrawlable(u)) return;
    const p = new URL(u);
    const key = p.pathname.replace(/\/+$/, "").replace(/\/index\.(html?|php)$/i, "").toLowerCase() + p.search;
    if (key === "" || found.has(key) || SKIP_PAGE.test(p.pathname)) return;
    if (!robotsAllows(robots, CRAWLER_TOKEN, p.pathname + p.search)) return;
    const kind = PAGE_KINDS.find(([, , re]) => re.test(p.pathname));
    if (kind) kinds.add(kind[0]);
    const depth = p.pathname.split("/").filter(Boolean).length;
    found.set(key, { url: u, score: (guess || (kind ? kind[1] : 10)) - Math.min(8, depth * 2) - (p.search ? 5 : 0), guess: !!guess });
  };
  // Links in the document only: markup inside scripts and templates (e.g. JS template strings) isn't a link.
  const doc = String(html).replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1>/gi, " ");
  for (const m of doc.matchAll(/<a\b([^>]*)>/gi)) {
    if (found.size >= 400) break;
    const href = attrs(m[1]).href;
    if (href) consider(href);
  }
  if (!kinds.has("contact")) for (const [p, s] of [["/contact", 95], ["/contact-us", 94]]) consider(`${base.origin}${p}`, s);
  if (!kinds.has("about")) for (const [p, s] of [["/about", 75], ["/about-us", 74]]) consider(`${base.origin}${p}`, s);
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, max).map(x => x.url);
}

/** Reads the pages a few at a time and stops starting new ones once the time budget is nearly spent. */
async function readPages(urls, host, deadline) {
  const out = [];
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      const left = deadline - Date.now();
      if (left < 1500) return;
      const r = await fetchPublic(urls[i], Math.min(PAGE_MS, left));
      const html = r.ok && /html/i.test(r.headers["content-type"] || "") && sameSite(r.finalUrl, host) ? r.text : null;
      out.push({ i, url: urls[i], final_url: r.finalUrl, status: r.status, identity: html ? extractIdentity(html, r.finalUrl) : null });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out.sort((a, b) => a.i - b.i).map(({ i, ...p }) => p);
}

// ─── domain owner and hosting network ─────────────────────────────────────────

/** The registrant from the registry's answer, else from the registrar's own RDAP service (where .com keeps it). */
async function domainOwner(rdap) {
  if (!rdap) return null;
  if (rdap.registrant) return rdap.registrant;
  if (!rdap.registrar_rdap) return { status: "unknown" };
  const r = await fetchPublic(rdap.registrar_rdap, REGISTRAR_MS);
  if (!r.ok) return { status: "unknown" };
  try { return registrantFromRdap(JSON.parse(r.text)) || { status: "unknown" }; } catch { return { status: "unknown" }; }
}

/**
 * Google's DNS-over-HTTPS JSON API, used only as a fallback for the Team Cymru zone, which Cloudflare's resolver
 * often can't reach ("No Reachable Authority"). The names looked up here contain only the server's public IP
 * (reversed) and an AS number — never the scanned site's domain, which stays on the app's usual Cloudflare resolver.
 */
async function googleDns(name, type, ms = 4000) {
  try {
    const r = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return { ok: false, answers: [] };
    const j = await r.json();
    if (j.Status !== 0 && j.Status !== 3) return { ok: false, answers: [] };
    return { ok: true, answers: (j.Answer || []).filter(a => a.type === 16).map(a => ({ type: a.type, data: String(a.data) })) };
  } catch { return { ok: false, answers: [] }; }
}

/**
 * The network the site's server address belongs to, from Team Cymru's public IP-to-ASN data over DNS:
 * { ip, asn, name, country }, or null when the address can't be found. The A record goes through `dns`
 * (Cloudflare); the Cymru lookups fall back to Google's resolver when `dns` can't reach the Cymru zone.
 */
export async function hostingNetwork(host, dns = dnsQuery) {
  let ip = isIpLiteral(host) && /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : null;
  if (!ip) ip = (await dns(host, "A")).answers?.map(a => a.data).find(d => /^\d+\.\d+\.\d+\.\d+$/.test(d)) || null;
  if (!ip) return null;
  const cymru = async name => { const r = await dns(name, "TXT"); return r.ok && r.answers?.length ? r : googleDns(name, "TXT"); };
  const fields = r => (r.answers?.[0] ? txtValue(r.answers[0].data).split("|").map(s => s.trim()) : null);
  const origin = fields(await cymru(`${ip.split(".").reverse().join(".")}.origin.asn.cymru.com`));
  const asn = origin?.[0]?.split(/\s+/)[0];
  if (!asn || !/^\d+$/.test(asn)) return { ip, asn: null, name: null, country: null };
  const desc = fields(await cymru(`AS${asn}.asn.cymru.com`));
  const raw = desc?.[4] || "";
  const name = (raw.includes(" - ") ? raw.split(" - ").slice(1).join(" - ") : raw).replace(/,\s*[A-Z]{2}$/, "").trim();
  return { ip, asn: Number(asn), name: name.slice(0, 80) || null, country: origin?.[2] || desc?.[1] || null };
}

/**
 * Starts everything the panel needs beyond the normal scan, alongside it: more pages (once the homepage and
 * robots.txt are in), the domain owner (once RDAP is in) and the hosting network. Never throws.
 */
export async function gatherFootprint({ host, homeP, robotsP, rdapP, dns = dnsQuery }) {
  const started = Date.now();
  const pagesPart = (async () => {
    const home = await homeP;
    if (!home?.html || home.status >= 400) return { home: null, pages: [] };
    const base = home.final_url || `https://${host}/`;
    const homeIdentity = extractIdentity(home.html, base);
    const robotsRes = await robotsP;
    if (robotsRes?.status >= 500) return { home: homeIdentity, pages: [] }; // robots.txt erroring means "don't crawl"
    const robots = robotsRes?.ok && !/<html/i.test(robotsRes.text.slice(0, 500)) ? parseRobots(robotsRes.text) : null;
    const pages = await readPages(pickPages(home.html, base, host, robots), host, started + PAGES_BUDGET_MS);
    return { home: homeIdentity, pages };
  })().catch(() => ({ home: null, pages: [] }));
  const [part, owner, network] = await Promise.all([
    pagesPart,
    Promise.resolve(rdapP).then(domainOwner).catch(() => null),
    hostingNetwork(host, dns).catch(() => null),
  ]);
  return { ...part, owner, network };
}

// ─── the panel ────────────────────────────────────────────────────────────────

const DNS_HOSTS = [
  ["Cloudflare", /\.ns\.cloudflare\.com$/], ["GoDaddy", /\.domaincontrol\.com$/], ["Amazon Route 53", /\.awsdns-\d+\./],
  ["Google Cloud DNS", /\.googledomains\.com$/], ["Namecheap", /\.registrar-servers\.com$/], ["Hostinger", /\.dns-parking\.com$|\.hostinger\.(com|in)$/],
  ["Vercel", /\.vercel-dns\.com$/], ["NS1", /\.nsone\.net$/], ["Wix", /\.wixdns\.net$/], ["Squarespace", /\.squarespacedns\.com$/],
  ["DigitalOcean", /\.digitalocean\.com$/], ["Azure DNS", /\.azure-dns\./], ["BigRock", /\.bigrock\.(in|com)$/], ["HostGator", /\.hostgator\.(com|in)$/],
  ["Bluehost", /\.bluehost\.com$/], ["IONOS", /\.ui-dns\./], ["OVHcloud", /\.ovh\.net$/], ["Hetzner", /\.(hetzner|your-server)\.[a-z]+$/],
  ["Name.com", /\.name\.com$/], ["Porkbun", /\.porkbun\.com$/], ["Zoho", /\.zoho\.(com|in)$/], ["Linode (Akamai)", /\.linode\.com$/],
];
const dnsHost = ns => {
  const n = list(ns)[0];
  if (!n) return null;
  return DNS_HOSTS.find(([, re]) => re.test(n))?.[0] || organizationalDomain(n) || n;
};

const EDGES = [
  ["Cloudflare", h => !!h["cf-ray"] || /^cloudflare/i.test(h.server || "")], ["Vercel", h => !!h["x-vercel-id"]],
  ["Netlify", h => !!h["x-nf-request-id"] || /netlify/i.test(h.server || "")], ["Amazon CloudFront", h => !!h["x-amz-cf-id"]],
  ["Fastly", h => !!h["fastly-debug-digest"] || /^cache-/.test(h["x-served-by"] || "")], ["Akamai", h => /akamai/i.test(h.server || "") || !!h["x-akamai-transformed"]],
  ["GitHub Pages", h => !!h["x-github-request-id"]], ["Google Cloud", h => /google frontend/i.test(h.server || "")],
  ["Sucuri firewall", h => !!h["x-sucuri-id"]], ["Hostinger", h => !!h["x-hcdn-request-id"] || /hostinger/i.test(h.platform || "")],
  ["Microsoft Azure", h => !!h["x-azure-ref"] || !!h["x-msedge-ref"]],
];

const bizKey = s => String(s || "").toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|inc|llc|co|company|corporation|corp|the)\b/g, "").replace(/[^a-z0-9]/g, "");

/** The display-ready panel for the free check, from collectSite's data (null when the footprint wasn't gathered). */
export function footprintSummary(data) {
  const fp = data?.footprint;
  if (!fp) return null;
  const year = new Date().getUTCFullYear();
  const pages = [{ url: data.home?.final_url || data.home?.url, status: data.home?.status, identity: fp.home }, ...fp.pages];
  const read = pages.filter(p => p.identity);

  const merged = { phones: new Map(), emails: new Map(), addresses: new Map(), profiles: new Map(), registrations: new Map() };
  const add = (map, key, item, where) => {
    if (!key) return;
    const cur = map.get(key) || { ...item, pages: [] };
    if (item.schema) cur.schema = true;
    if (where && !cur.pages.includes(where) && cur.pages.length < 3) cur.pages.push(where);
    map.set(key, cur);
  };
  const first = f => read.map(p => f(p.identity)).find(v => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)) ?? null;
  const all = f => [...new Set(read.flatMap(p => f(p.identity)).filter(Boolean))];
  for (const p of read) {
    const where = pathOf(p.url), id = p.identity;
    for (const x of id.phones) add(merged.phones, x.key, { display: x.display, schema: x.schema }, where);
    for (const x of id.emails) add(merged.emails, x.value, { value: x.value, schema: x.schema }, where);
    for (const x of id.addresses) add(merged.addresses, addressKey(x.value), { value: x.value, schema: x.schema }, where);
    for (const x of id.profiles) add(merged.profiles, x.url.toLowerCase().replace(/\/+$/, ""), { network: x.network, url: x.url }, null);
    for (const x of id.registrations) add(merged.registrations, x.value, { label: x.label, value: x.value, detail: x.detail }, where);
  }
  const values = (map, n = LIST) => [...map.values()].slice(0, n);
  const phones = values(merged.phones), emails = values(merged.emails), addresses = values(merged.addresses, 5);
  const profiles = values(merged.profiles, 12).map(({ pages: _p, schema: _s, ...x }) => x);
  const copyright = read.map(p => p.identity.copyright).find(c => c?.year) || first(id => id.copyright);
  const names = all(id => [...id.names, id.site_name]).slice(0, 4);
  const legalNames = all(id => id.legal_names).slice(0, 3);
  const maps = { link: first(id => id.maps[0]), embed: read.some(p => p.identity.maps_embed), geo: first(id => id.geo) };

  // Domain
  const r = data.rdap;
  const owner = fp.owner || null;
  const domain = r ? {
    name: r.domain, registrar: r.registrar, created: r.created, age_years: r.age_years, expires: r.expires, days_left: r.days_left,
    transfer_lock: r.status?.length ? r.status.some(s => /transfer\s*prohibited/i.test(s)) : null,
    dns_host: dnsHost(r.nameservers), nameservers: (r.nameservers || []).slice(0, 4), owner,
  } : null;

  // Hosting and software
  const hd = data.home?.headers || {};
  const generator = first(id => id.generator);
  const software = [...new Set([hd.server, hd["x-powered-by"], hd["x-aspnet-version"] ? `ASP.NET ${hd["x-aspnet-version"]}` : null, hd["x-generator"], generator]
    .filter(Boolean).map(s => String(s).slice(0, 60)))].slice(0, 5);
  const hosting = {
    ip: fp.network?.ip || null, network: fp.network?.name || null, country: fp.network?.country || null,
    edge: EDGES.filter(([, test]) => test(hd)).map(([n]) => n),
    software, versions_exposed: software.filter(s => /\d+\.\d+/.test(s)),
  };

  // Certificate
  const t = data.tls;
  const org = data.org || organizationalDomain(data.host);
  const certificate = t ? {
    issuer: t.issuer, verified_org: t.subject_org || null, verified_place: t.subject_place || null, expires: t.valid_to, days_left: t.days_left,
    other_names: org ? list(t.san).filter(n => !n.startsWith("*") && n !== data.host && n !== org && n !== `www.${org}` && n.endsWith(`.${org}`)).slice(0, 10) : [],
  } : null;

  const e = data.email;
  const email = e ? { provider: e.provider?.name || null, senders: (e.senders || []).slice(0, 6), mx: (e.mx?.records || []).slice(0, 3).map(m => m.host) } : null;
  const pg = data.home?.page || {};
  const tracking = { tools: pg.analytics || [], third_party: (pg.third_party_hosts || []).length, hosts: (pg.third_party_hosts || []).slice(0, 6) };

  // Things worth fixing, most important first.
  const flags = [];
  const warn = t => flags.push({ level: "warn", text: t }), info = t => flags.push({ level: "info", text: t });
  const missing = [phones.length && !phones.some(p => p.schema) ? "phone number" : null, addresses.length && !addresses.some(a => a.schema) ? "address" : null].filter(Boolean);
  if (missing.length) warn(`Your ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} on your pages but not in the structured data (Organization / LocalBusiness) that search engines and AI assistants read. Add ${missing.length > 1 ? "them" : "it"} there.`);
  if (owner?.status === "shown" && owner.org) {
    const ok = bizKey(owner.org);
    const ours = [...names, ...legalNames, copyright?.holder, org?.split(".")[0]].map(bizKey).filter(k => k.length >= 3);
    if (ok.length >= 3 && !ours.some(k => k.includes(ok) || ok.includes(k))) warn(`Your domain is registered to “${owner.org}”. If that's your web designer or agency rather than your business, ask them to move it into an account you own: whoever holds the domain controls your website and email.`);
  }
  if (domain?.transfer_lock === false) warn("Your domain has no transfer lock. Turn on “domain lock” at your registrar so it can't be moved to another registrar without you.");
  if (hosting.versions_exposed.length) warn(`Your site tells every visitor which software versions it runs (${hosting.versions_exposed.join(", ")}). Ask your host or developer to hide version numbers, so attackers can't look up known weaknesses for them.`);
  if (copyright?.year && copyright.year < year - 1) warn(`Your footer says © ${copyright.year}. To visitors that reads like a site nobody looks after. Update it to ${year}.`);
  if (phones.length > 1) info(`We found ${phones.length} different phone numbers. If any of them is out of date, customers (and AI assistants quoting your site) may use it.`);
  if (!addresses.length) info("We couldn't find a street address on the pages we read. If customers visit you, show it on your contact page and in your structured data, so search engines and AI assistants can place you.");
  else if (!maps.link && !maps.embed) info("There's no link to your Google Maps listing. Link it from your contact page so customers, and Google, connect your site to your Business Profile.");
  if (!profiles.length) info("We found no links to your social or listing profiles. Link them from your site (and list them as sameAs in your structured data) so search engines and AI assistants can confirm who you are.");
  if (emails.length && emails.every(x => FREE_MAIL.test(x.value)) && org) info(`Your site lists ${emails.slice(0, 2).map(x => x.value).join(" and ")}. An address @${org} looks more established and stays yours if you change email provider.`);

  return {
    pages_read: pages.map(p => ({ path: pathOf(p.url), status: p.status || 0, read: !!p.identity })),
    pages_in_sitemap: data.sitemap?.found ? data.sitemap.urls.length : null,
    business: {
      names, legal_names: legalNames, addresses, phones, emails, hidden_emails: read.reduce((n, p) => n + p.identity.hidden_emails, 0),
      whatsapp: all(id => id.whatsapp).slice(0, 3), hours: all(id => id.hours).slice(0, 7), founders: all(id => id.founders).slice(0, 3),
      founded: first(id => id.founded), rating: first(id => id.rating), price_range: first(id => id.price_range),
      registrations: values(merged.registrations), maps, copyright, web_designer: first(id => id.credit),
    },
    profiles, domain, hosting, certificate, email, tracking,
    flags: [...flags.filter(f => f.level === "warn"), ...flags.filter(f => f.level === "info")].slice(0, 6),
  };
}
