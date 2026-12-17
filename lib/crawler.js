/**
 * Crawling primitives: robots.txt (RFC 9309), XML sitemaps, URL normalisation and HTML extraction.
 * Pure functions except fetchPageRecord, which goes through net.js (SSRF-safe, capped).
 * Page HTML is untrusted input: it is only parsed into plain data here, never executed.
 */
import { fetchPublic } from "./net.js";

export const CRAWLER_TOKEN = "heyranksbot";

// ─── robots.txt ───────────────────────────────────────────────────────────────

/** { groups: [{ agents, rules: [{ allow, path }], crawlDelay }], sitemaps } */
export function parseRobots(text) {
  const groups = [], sitemaps = [];
  let cur = null, lastWasAgent = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [], crawlDelay: null }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") { if (val) sitemaps.push(val); continue; }
    if (!cur) continue;
    if (key === "allow" || key === "disallow") {
      if (val || key === "allow") cur.rules.push({ allow: key === "allow", path: val }); // "Disallow:" (empty) allows everything
    } else if (key === "crawl-delay") {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) cur.crawlDelay = n;
    }
  }
  return { groups, sitemaps };
}

/** Rules for one crawler: every group naming it (case-insensitive), else the "*" groups (RFC 9309 §2.2.1). */
function groupFor(robots, agent) {
  const a = agent.toLowerCase();
  const named = robots.groups.filter(g => g.agents.includes(a));
  const pick = named.length ? named : robots.groups.filter(g => g.agents.includes("*"));
  return { rules: pick.flatMap(g => g.rules), crawlDelay: pick.find(g => g.crawlDelay !== null)?.crawlDelay ?? null };
}

/**
 * Does a robots.txt path pattern (with * and $) match this path? Linear-time wildcard matching (a
 * hostile robots.txt with many * can't make it backtrack): the first literal part must be a prefix,
 * middle parts are found left to right, and with $ the last part must end the path.
 */
export function robotsPatternMatches(pattern, path) {
  if (!pattern) return false;
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  if (parts.length === 1) return !anchored || path.length === pos;
  const last = parts.length - 1;
  for (let i = 1; i < last; i++) {
    const at = path.indexOf(parts[i], pos);
    if (at < 0) return false;
    pos = at + parts[i].length;
  }
  return anchored ? path.length - parts[last].length >= pos && path.endsWith(parts[last]) : path.indexOf(parts[last], pos) >= 0;
}

/** Longest matching rule wins; on a tie, allow wins (RFC 9309 §2.2.2). /robots.txt itself is always allowed. */
export function robotsAllows(robots, agent, pathWithQuery) {
  if (!robots) return true;
  const path = pathWithQuery || "/";
  if (path === "/robots.txt") return true;
  let best = null;
  for (const r of groupFor(robots, agent).rules) {
    if (!robotsPatternMatches(r.path, path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

export const robotsCrawlDelay = (robots, agent) => (robots ? groupFor(robots, agent).crawlDelay : null);

// ─── sitemaps ─────────────────────────────────────────────────────────────────

const decodeXml = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();

/** { type: "urlset" | "index" | null, urls: [{ loc, lastmod }], sitemaps: [loc] } */
export function parseSitemap(xml) {
  const s = String(xml || "");
  const type = /<sitemapindex[\s>]/i.test(s) ? "index" : /<urlset[\s>]/i.test(s) ? "urlset" : null;
  const blocks = tag => [...s.matchAll(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, "gi"))].map(m => m[0]);
  const field = (block, name) => { const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i")); return m ? decodeXml(m[1]) : null; };
  return {
    type,
    urls: type === "urlset" ? blocks("url").map(b => ({ loc: field(b, "loc"), lastmod: field(b, "lastmod") })).filter(u => u.loc) : [],
    sitemaps: type === "index" ? blocks("sitemap").map(b => field(b, "loc")).filter(Boolean) : [],
  };
}

// ─── URLs ─────────────────────────────────────────────────────────────────────

const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mov|avi|mp3|wav|ogg|zip|rar|7z|gz|tar|dmg|exe|msi|apk|docx?|xlsx?|pptx?|csv|woff2?|ttf|eot|css|js|json|xml|rss|txt)$/i;

/** Absolute, fragment-free http(s) URL with a lower-case host and no default port, or null. */
export function normalizeUrl(href, base) {
  let u;
  try { u = new URL(String(href).trim(), base); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
  return u.toString();
}

const bareHost = h => h.toLowerCase().replace(/^www\./, "");
/** Same website: the host itself or its www / non-www twin. */
export const sameSite = (url, host) => { try { return bareHost(new URL(url).hostname) === bareHost(host); } catch { return false; } };
export const isCrawlable = url => { try { return !SKIP_EXT.test(new URL(url).pathname); } catch { return false; } };

// ─── HTML extraction ──────────────────────────────────────────────────────────

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", hellip: "…", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", laquo: "«", raquo: "»" };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Attributes of one tag's attribute string; names lower-cased; "double", 'single' and unquoted values. */
export function attrs(str) {
  const out = {};
  for (const a of String(str).matchAll(/([a-zA-Z_:@][-a-zA-Z0-9_:.@]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    out[a[1].toLowerCase()] ??= decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
  }
  return out;
}
const tags = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b([^>]*)>`, "gi"))].map(m => attrs(m[1]));

// These read the page in one pass. The obvious patterns (<a>[\s\S]*?</a>) start over at every unclosed tag, which
// takes minutes on a large broken page.
/** Without an unfinished tag at the end, so "<[^>]*>" always finds its ">". */
const finished = html => { const i = html.indexOf("<", html.lastIndexOf(">") + 1); return i < 0 ? html : html.slice(0, i); };
/** Every <tag …>inner</tag>, up to the first closing tag. `names` is a pattern such as "script|style". */
function elements(html, names) {
  const out = [], open = new RegExp(`<(${names})\\b([^>]*)>`, "gi"), closes = {};
  for (let m; (m = open.exec(html));) {
    const from = open.lastIndex, tag = m[1].toLowerCase(), c = (closes[tag] ??= { re: new RegExp(`</${tag}\\s*>`, "gi"), at: 0 });
    if (c.at >= 0 && c.at < from) { c.re.lastIndex = from; c.at = c.re.exec(html)?.index ?? -1; c.end = c.re.lastIndex; }
    if (c.at < 0) continue; // never closed
    out.push({ attrs: m[2], tag, inner: html.slice(from, c.at), start: m.index, end: c.end });
    open.lastIndex = c.end;
  }
  return out;
}
const cut = (html, parts) => { let out = "", at = 0; for (const p of parts) { out += `${html.slice(at, p.start)} `; at = p.end; } return out + html.slice(at); };
function withoutComments(html) {
  const parts = [];
  for (let start = html.indexOf("<!--"); start >= 0; start = html.indexOf("<!--", parts.at(-1).end)) {
    const end = html.indexOf("-->", start + 4);
    if (end < 0) break;
    parts.push({ start, end: end + 3 });
  }
  return cut(html, parts);
}
const clean = s => decodeEntities(finished(String(s)).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

const ANALYTICS = [
  ["Google Analytics / Tag Manager", /googletagmanager\.com\/(gtag\/js|gtm\.js)|google-analytics\.com\/(analytics|ga)\.js|gtag\(\s*['"]config/i],
  ["Plausible", /plausible\.io\/js/i], ["Matomo", /matomo(\.js|\.php)|_paq\.push/i], ["Microsoft Clarity", /clarity\.ms\/tag/i],
  ["Hotjar", /static\.hotjar\.com/i], ["Meta Pixel", /connect\.facebook\.net\/[^"']+\/fbevents\.js|fbq\(\s*['"]init/i],
  ["Umami", /umami(\.is)?\/script\.js|data-website-id/i], ["Fathom", /cdn\.usefathom\.com/i], ["Segment", /cdn\.segment\.com/i],
  ["Vercel Analytics", /\/_vercel\/insights\/script\.js/i], ["Cloudflare Web Analytics", /static\.cloudflareinsights\.com/i],
];
const CTA_TEXT = /\b(contact( us)?|call( us| now)?|book( now| a| an| your)?|get (a |your )?(quote|started|in touch|free)|request|enquire|enquiry|inquire|buy|order|shop now|sign ?up|start (now|free|your)|subscribe|schedule|try (it )?(free|now)|download|apply now|whatsapp|get directions|reserve)\b/i;
const TRUST_TEXT = /\b(testimonials?|reviews?|rated \d|\d(\.\d)? ?(stars?|★)|trusted by|case stud(y|ies)|our clients|happy (customers|clients|patients)|as seen (in|on)|award|certified|accredited)\b/i;
const PRICE_TEXT = /(\b(pricing|price list|plans? (&|and) pricing|per month|\/mo(nth)?\b|starting at|from \$|fees)\b|[$€£₹]\s?\d|\b(rs\.?|inr|aed|usd)\s?\d)/i;

/** Small, fast 53-bit string hash (cyrb53). */
export function hash53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const MINHASH_SEEDS = 32;
/** MinHash signature of 5-word shingles; two signatures' agreement estimates text overlap (Jaccard). */
export function minhash(words) {
  const sig = new Array(MINHASH_SEEDS).fill(Number.MAX_SAFE_INTEGER);
  for (let i = 0; i + 5 <= Math.min(words.length, 3000); i++) {
    const sh = words.slice(i, i + 5).join(" ");
    for (let k = 0; k < MINHASH_SEEDS; k++) { const v = hash53(sh, k + 1); if (v < sig[k]) sig[k] = v; }
  }
  return words.length >= 5 ? sig : null;
}
export const similarity = (a, b) => (a && b ? a.filter((v, i) => v === b[i]).length / a.length : 0);

// schema.org's own list of business types: every type under LocalBusiness, and the other kinds of Organization
// (bands, sports teams and research projects left out). From schema.org's published vocabulary, 17 Dec 2026.
const LOCAL_TYPES = new Set((
  "AccountingService AdultEntertainment AmusementPark AnimalShelter ArchiveOrganization ArtGallery Attorney Audiology AutoBodyShop AutoDealer AutoPartsStore AutoRental " +
  "AutoRepair AutoWash AutomotiveBusiness Bakery BankOrCreditUnion BarOrPub BeautySalon BedAndBreakfast BikeStore BookStore BowlingAlley Brewery CafeOrCoffeeShop " +
  "Campground Casino ChildCare ClothingStore ComedyClub CommunityHealth ComputerStore ConvenienceStore CovidTestingFacility DaySpa Dentist DepartmentStore Dermatology " +
  "DietNutrition Distillery DryCleaningOrLaundry Electrician ElectronicsStore Emergency EmergencyService EmploymentAgency EntertainmentBusiness ExerciseGym " +
  "FastFoodRestaurant FinancialService FireStation Florist FoodEstablishment FurnitureStore GardenStore GasStation GeneralContractor Geriatric GolfCourse " +
  "GovernmentOffice GroceryStore Gynecologic HVACBusiness HairSalon HardwareStore HealthAndBeautyBusiness HealthClub HobbyShop HomeAndConstructionBusiness " +
  "HomeGoodsStore Hospital Hostel Hotel HousePainter IceCreamShop IndividualPhysician InsuranceAgency InternetCafe JewelryStore LegalService Library LiquorStore " +
  "LocalBusiness Locksmith LodgingBusiness MedicalBusiness MedicalClinic MensClothingStore Midwifery MobilePhoneStore Motel MotorcycleDealer MotorcycleRepair " +
  "MovieRentalStore MovieTheater MovingCompany MusicStore NailSalon NightClub Notary Nursing Obstetric OfficeEquipmentStore Oncologic Ophthalmology Optician Optometric " +
  "Otolaryngologic OutletStore PawnShop Pediatric PetStore Pharmacy Physician PhysiciansOffice Physiotherapy PlasticSurgery Plumber Podiatric PoliceStation PostOffice " +
  "PrimaryCare ProfessionalService Psychiatric PublicHealth PublicSwimmingPool RadioStation RealEstateAgent RecyclingCenter Resort Restaurant RoofingContractor " +
  "SelfStorage ShoeStore ShoppingCenter SkiResort SportingGoodsStore SportsActivityLocation SportsClub StadiumOrArena Store TattooParlor TelevisionStation TennisComplex " +
  "TireShop TouristInformationCenter ToyStore TravelAgency VacationRental WholesaleStore Winery ").trim().split(" "));
const ORG_TYPES = new Set((
  "Airline CollegeOrUniversity Consortium Cooperative Corporation DiagnosticLab EducationalOrganization ElementarySchool GovernmentOrganization HighSchool LibrarySystem " +
  "MedicalOrganization MiddleSchool NGO NewsMediaOrganization OnlineBusiness OnlineMarketplace OnlineStore Organization PoliticalParty Preschool ResearchOrganization " +
  "School SearchRescueOrganization SportsOrganization VeterinaryCare WorkersUnion ").trim().split(" "));
// Made-up names such as "DentalClinic" are common and still show what's meant.
export const isLocalType = t => LOCAL_TYPES.has(t) || /.(Business|Clinic)$/.test(t) && t !== "OnlineBusiness";
export const isBusinessType = t => isLocalType(t) || ORG_TYPES.has(t) || /Organization$/.test(t);
/** Types can be written "Dentist", "schema:Dentist" or "https://schema.org/Dentist". */
export const typesOf = t => [t].flat().filter(x => typeof x === "string").map(x => x.replace(/^(https?:\/\/(www\.)?schema\.org\/|schema:)/i, ""));
const firstText = (nodes, key) => nodes.map(x => x?.[key]).flat().find(v => (typeof v === "string" || typeof v === "number") && String(v).trim());
const addressText = a => (typeof a === "string" ? a : a && typeof a === "object"
  ? [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry?.name || a.addressCountry].filter(x => (typeof x === "string" || typeof x === "number") && String(x).trim()).join(", ") : "").slice(0, 200);

/** Every JSON-LD @type in the page (nested and @graph included), plus dates and key business facts. */
function jsonLd(html) {
  const types = new Set(), dates = [], errors = [];
  const facts = {}; // name, telephone, email, address, priceRange, geo — first found wins
  const business = { same_as: new Set(), contact_point: false, hours: false, locality: null, site_name: null };
  let blocks = 0;
  for (const s of elements(html, "script")) {
    if (!/application\/ld\+json/i.test(attrs(s.attrs).type || "")) continue;
    blocks++;
    let data;
    try { data = JSON.parse(s.inner.trim()); } catch { errors.push("A JSON-LD block isn't valid JSON."); continue; }
    const walk = (n, depth = 0) => {
      if (!n || typeof n !== "object" || depth > 8) return;
      if (Array.isArray(n)) return n.forEach(x => walk(x, depth + 1));
      const t = typesOf(n["@type"]);
      // The business itself, not an author (Person) or an offering (plain "Service"): their names aren't the business's.
      const isBusiness = t.some(isBusinessType);
      for (const x of t) types.add(x);
      for (const k of ["dateModified", "datePublished"]) if (typeof n[k] === "string") dates.push(n[k]);
      if (t.includes("WebSite") && !business.site_name && typeof n.name === "string") business.site_name = n.name.slice(0, 100);
      if (isBusiness) {
        for (const u of [n.sameAs].flat()) if (typeof u === "string" && /^https?:/i.test(u) && business.same_as.size < 20) business.same_as.add(u.slice(0, 300));
        if (n.contactPoint) business.contact_point = true;
        if (n.openingHours || n.openingHoursSpecification) business.hours = true;
        const town = [n.address].flat().find(a => typeof a?.addressLocality === "string")?.addressLocality;
        if (town && !business.locality) business.locality = town.slice(0, 80);
        if (!facts.name && typeof n.name === "string") facts.name = n.name.slice(0, 100);
        // A phone number or address is often given in a contactPoint or a location instead of on the business itself.
        const places = [n, ...[n.contactPoint].flat(), ...[n.location].flat()];
        for (const [k, max] of [["telephone", 30], ["email", 80]]) { const v = !facts[k] && firstText(places, k); if (v) facts[k] = String(v).trim().slice(0, max); }
        const address = !facts.address && places.flatMap(x => [x?.address].flat()).map(addressText).find(Boolean);
        if (address) facts.address = address;
        if (!facts.priceRange && typeof n.priceRange === "string") facts.priceRange = n.priceRange.slice(0, 20);
        if (!facts.latitude && n.geo?.latitude) facts.latitude = String(n.geo.latitude).slice(0, 20);
        if (!facts.longitude && n.geo?.longitude) facts.longitude = String(n.geo.longitude).slice(0, 20);
      }
      for (const v of Object.values(n)) if (v && typeof v === "object") walk(v, depth + 1);
    };
    walk(data);
  }
  return { blocks, types: [...types].slice(0, 30), dates, errors, facts, business: { ...business, same_as: [...business.same_as] } };
}

const PROFILE_HOSTS = /(^|\.)(facebook\.com|instagram\.com|linkedin\.com|youtube\.com|twitter\.com|x\.com|threads\.net|threads\.com|pinterest\.[a-z.]+|t\.me|justdial\.com|practo\.com|tripadvisor\.[a-z.]+|zomato\.com|swiggy\.com|yelp\.[a-z.]+|trustpilot\.com|g2\.com|capterra\.[a-z.]+|clutch\.co|indiamart\.com|sulekha\.com|g\.page|crunchbase\.com|github\.com)$/i;
const SHARE_LINK = /\/(sharer|share|intent|dialog|shareArticle|pin\/create)([/?.]|$)/i;
const MAP_LINK = /(^|\/\/)(maps\.app\.goo\.gl|goo\.gl\/maps|g\.page|maps\.google\.[a-z.]+|(www\.)?google\.[a-z.]+\/maps|(www\.)?openstreetmap\.org)/i;
const REVIEW_LINK = /(^|\/\/)([a-z0-9-]+\.)*(trustpilot\.com|justdial\.com|practo\.com|tripadvisor\.[a-z.]+|zomato\.com|yelp\.[a-z.]+|g2\.com|capterra\.[a-z.]+|clutch\.co|sulekha\.com|producthunt\.com|apps\.apple\.com|play\.google\.com\/store|search\.google\.com\/local\/(write)?reviews|g\.page|share\.google)/i;
const REVIEW_WIDGET = /(widget\.trustpilot\.com|cdn\.trustindex\.io|reviewsonmywebsite\.com|birdeye\.com\/embed)/i;
// A number written so that it's clearly a phone number: +country code, an Indian mobile or landline, or the US pattern.
const PHONE_TEXT = /(\+\d{1,3}[\s-]?(\(?\d{2,5}\)?[\s-]?){2,4}\d{2,4})|\b[6-9]\d{4}[\s-]?\d{5}\b|\b0\d{2,4}[\s-]\d{6,8}\b|(\(\d{3}\)\s?|\b\d{3}[-.])\d{3}[-.]\d{4}\b/g;
const ADDRESS_TEXT = /\b(street|st\.|road|rd\.?|nagar|marg|lane|avenue|ave\.?|floor|building|sector|plot( no)?|block|colony|layout|cross|highway|suite|chowk|square)\b.{0,120}?\b(\d{3}\s?\d{3}|[A-Z]{2}\s\d{5}|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/i;
const AREA_TEXT = /\b(areas? we (serve|cover)|service areas?|proudly serving|we serve\b.{0,60}\b(across|in|and)|serving\b.{0,40}\b(and|across|since)|our (branches|locations|offices))\b/i;
const LOCATIONS_LINK = /\/(our-)?(locations?|branch(es)?|clinics?|centres?|centers?|outlets?|stores?|service-areas?|areas-we-serve|store-locator|locate[a-z-]*|find-(a|us|your)[a-z-]*)(\/|$|[?#.])/i;
const HOURS_TEXT = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b.{0,40}?\d{1,2}([:.]\d{2})?\s?(am|pm|a\.m|p\.m)|\bopen\b.{0,15}\b24\s?([x×/*]\s?7|hours)|\b24\s?([x×/*]\s?7|hours)\s?(open|emergency|pharmacy|reception|front desk)|\bopen (daily|every ?day|all days)\b|\b(opening|business|working|clinic|office|visiting|store|shop|consultation|opd) (hours|timings?)\b|(?<!\bhappy |\b\d{1,2} )\b(hours|timings?)\b.{0,12}?\d{1,2}([:.]\d{2})?\s?(am|pm)\b|\b\d{1,2}([:.]\d{2})?\s?a\.?m\.?\s?(-|–|—|to|till)\s?\d{1,2}([:.]\d{2})?\s?p\.?m\b/i;
const ABOUT = /about|our-story|our-team|who-we-are|meet-the/i;
const ABOUT_TEXT = /^(about\b|who we are|our (story|team|doctors|company|founder)|meet (the|our))/i;

/** What a customer or an AI assistant looks for before naming a business: answers, proof, place, hours, a number to tap. */
function trustSignals({ raw, bodyHtml, text, headings, anchors, ld, robotsMeta }) {
  const questionTexts = [...headings.map(x => x.text), ...elements(bodyHtml, "summary|dt|button").map(e => clean(e.inner))];
  const questions = new Set(questionTexts.filter(t => /[?？]$/.test(t) && t.length >= 12).map(t => t.toLowerCase()));
  const hostOf = u => { try { return new URL(u).hostname; } catch { return null; } };
  const hrefs = anchors.map(a => a.href);
  const profiles = [...hrefs.filter(u => /^(https?:)?\/\//i.test(u) && !SHARE_LINK.test(u)).map(u => u.replace(/^\/\//, "https://")), ...ld.business.same_as]
    .map(hostOf).filter(x => x && PROFILE_HOSTS.test(x)).map(x => x.toLowerCase().replace(/^(www|m|in|web)\./, ""));
  const embeds = tags(raw, "iframe").map(f => f.src || f["data-src"] || "");
  return {
    no_snippet: /\bnosnippet\b|max-snippet\s*:\s*0\b/.test(robotsMeta),
    questions: questions.size,
    faq: ld.types.some(t => /^(FAQPage|QAPage)$/.test(t)) || anchors.some(a => /faq|frequently-asked/i.test(a.href)) || /\b(faqs?|frequently asked quest)/i.test(text),
    profiles: [...new Set(profiles)].slice(0, 12),
    reviews: hrefs.some(u => REVIEW_LINK.test(u)) || REVIEW_WIDGET.test(raw) || ld.types.includes("AggregateRating"),
    map: hrefs.some(u => MAP_LINK.test(u)) || embeds.some(u => MAP_LINK.test(u)),
    address: !!ld.facts.address || ADDRESS_TEXT.test(text) || elements(bodyHtml, "address").some(e => /\d/.test(clean(cut(e.inner, elements(e.inner, "a"))))),
    area: AREA_TEXT.test(text) || anchors.some(a => LOCATIONS_LINK.test(a.href)),
    hours: ld.business.hours || HOURS_TEXT.test(text),
    about: anchors.some(a => ABOUT.test(a.href.replace(/^https?:\/\/[^/]+/i, "")) || ABOUT_TEXT.test(a.text)),
    phone_text: (text.match(PHONE_TEXT) || []).map(t => t.trim()).find(t => { const n = t.replace(/\D/g, "").length; return n >= 10 && n <= 14; }) ?? null, // not a date
  };
}

/**
 * Plain-data summary of one HTML page: everything the page-level checks and the AI analysts need.
 * `url` is the final URL after redirects (relative links resolve against it).
 */
export function extractPage(html, url) {
  const h = finished(String(html || ""));
  const head = elements(h, "head")[0]?.inner || finished(h.slice(0, 20000));
  const metas = tags(head, "meta");
  const meta = (attr, val) => metas.find(m => (m[attr] || "").toLowerCase() === val)?.content ?? null;
  const links = tags(head, "link");
  const rel = r => links.filter(l => (l.rel || "").toLowerCase().split(/\s+/).includes(r));
  const base = tags(head, "base")[0]?.href;
  const baseUrl = normalizeUrl(base || url, url) || url;

  const titleRaw = elements(head, "title")[0]?.inner;
  const robotsMeta = [meta("name", "robots"), meta("name", "googlebot")].filter(Boolean).join(", ").toLowerCase();

  // Visible document only: markup inside scripts, templates and comments (e.g. JS template strings) isn't part of the page.
  const visible = withoutComments(h), noHead = cut(visible, elements(visible, "head").slice(0, 1));
  const bodyHtml = finished(cut(noHead, elements(noHead, "script|style|noscript|svg|template|iframe")));

  const headings = elements(bodyHtml, "h[1-6]").slice(0, 60).map(e => ({ level: Number(e.tag[1]), text: clean(e.inner).slice(0, 160) }));

  const anchors = [];
  for (const e of elements(bodyHtml, "a")) {
    if (anchors.length >= 1500) break; // big menus come before the footer links
    const a = attrs(e.attrs);
    if (!a.href) continue;
    const text = clean(e.inner).slice(0, 120) || (attrs(e.inner.match(/<img\b([^>]*)>/i)?.[1] || "").alt ?? "");
    anchors.push({ href: a.href, text, nofollow: /\bnofollow\b/i.test(a.rel || "") });
  }
  const resolved = anchors.map(a => ({ ...a, url: normalizeUrl(a.href, baseUrl) }));
  const host = new URL(url).hostname;
  const internal = [], external = [];
  for (const a of resolved) {
    if (!a.url) continue;
    (sameSite(a.url, host) ? internal : external).push({ url: a.url, text: a.text, nofollow: a.nofollow });
  }

  const images = tags(bodyHtml, "img").slice(0, 300).map(i => ({ src: (i.src || i["data-src"] || "").slice(0, 300), alt: i.alt === undefined ? null : i.alt, sized: !!(i.width && i.height) }));

  const text = clean(bodyHtml);
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);

  const ld = jsonLd(h);
  const scripts = tags(h, "script").map(s => s.src).filter(Boolean);
  const scriptHosts = [...new Set(scripts.map(s => { try { return new URL(s, baseUrl).hostname; } catch { return null; } }).filter(x => x && !sameSite(`https://${x}/`, host)))];

  // Mixed content: http:// subresources on an https page. Scripts, frames and stylesheets are blocked by browsers.
  const mixed = { active: [], passive: [] };
  if (url.startsWith("https://")) {
    const isHttp = v => /^http:\/\//i.test(v || "");
    for (const s of tags(h, "script")) if (isHttp(s.src)) mixed.active.push(s.src);
    for (const f of tags(h, "iframe")) if (isHttp(f.src)) mixed.active.push(f.src);
    for (const l of tags(h, "link")) if (/stylesheet/i.test(l.rel || "") && isHttp(l.href)) mixed.active.push(l.href);
    for (const t of ["img", "source", "video", "audio"]) for (const x of tags(h, t)) if (isHttp(x.src)) mixed.passive.push(x.src);
    mixed.active = [...new Set(mixed.active)].slice(0, 10); mixed.passive = [...new Set(mixed.passive)].slice(0, 10);
  }

  // Forms: inputs a screen reader can't name (no <label for>, wrapping <label>, aria-label or aria-labelledby).
  const labelled = new Set(tags(h, "label").map(l => l.for).filter(Boolean));
  const formFields = html => [...html.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)].map(m => ({ tag: m[1].toLowerCase(), a: attrs(m[2]) }))
    .filter(f => f.tag !== "input" || !/^(hidden|submit|button|reset|image)$/i.test(f.a.type || ""));
  const fields = formFields(bodyHtml);
  const outsideLabels = formFields(cut(bodyHtml, elements(bodyHtml, "label")));
  const unlabelled = outsideLabels.filter(f => !(f.a.id && labelled.has(f.a.id)) && !f.a["aria-label"] && !f.a["aria-labelledby"]).length;

  const buttons = elements(bodyHtml, "button").map(e => clean(e.inner));
  const ctaTexts = [...buttons, ...anchors.map(a => a.text)].filter(t => t && CTA_TEXT.test(t)).slice(0, 8);
  const phones = anchors.filter(a => /^tel:/i.test(a.href)).length, emails = anchors.filter(a => /^mailto:/i.test(a.href)).length;
  const whatsapp = anchors.filter(a => /(wa\.me|api\.whatsapp\.com)/i.test(a.href)).length;
  const lowerHrefs = anchors.map(a => a.href.toLowerCase());

  return {
    url,
    title: titleRaw === undefined ? null : clean(titleRaw),
    description: meta("name", "description")?.trim() ?? null,
    robots: robotsMeta || null,
    noindex: /\bnoindex\b|\bnone\b/.test(robotsMeta),
    canonical: (() => { const c = rel("canonical")[0]?.href; return c ? normalizeUrl(c, baseUrl) : null; })(),
    lang: (h.match(/<html\b([^>]*)>/i) && attrs(h.match(/<html\b([^>]*)>/i)[1]).lang) || null,
    viewport: meta("name", "viewport") !== null,
    og: { title: meta("property", "og:title"), description: meta("property", "og:description"), image: meta("property", "og:image"), site_name: meta("property", "og:site_name") },
    hreflang: rel("alternate").filter(l => l.hreflang).length,
    headings,
    h1: headings.filter(x => x.level === 1).map(x => x.text),
    links: { internal: internal.slice(0, 300), external: external.slice(0, 100) },
    images: { total: images.length, missing_alt: images.filter(i => i.alt === null).map(i => i.src).slice(0, 20), missing_alt_count: images.filter(i => i.alt === null).length, unsized: images.filter(i => !i.sized).length },
    words: words.length,
    text_excerpt: text.slice(0, 600),
    text_hash: words.length ? hash53(words.join(" ")) : null,
    minhash: minhash(words),
    vocab: [...new Set(words)].slice(0, 10_000).join(" "), // every different word on the page: is a phrase already there?
    jsonld: ld,
    dates: [meta("property", "article:modified_time"), meta("property", "article:published_time"), ...ld.dates].filter(Boolean).slice(0, 4),
    scripts: scripts.length,
    third_party_hosts: scriptHosts.slice(0, 20),
    analytics: ANALYTICS.filter(([, re]) => re.test(h)).map(([n]) => n),
    mixed,
    forms: { count: (h.match(/<form\b/gi) || []).length, fields: fields.length, unlabelled },
    conversion: {
      cta: ctaTexts, phones, emails, whatsapp,
      contact_link: lowerHrefs.some(x => /contact|enquir|get-in-touch|book/.test(x)),
      privacy_link: lowerHrefs.some(x => /privacy/.test(x)),
      trust: TRUST_TEXT.test(text) || ld.types.some(t => /Review|AggregateRating/i.test(t)),
      pricing: PRICE_TEXT.test(text) || lowerHrefs.some(x => /pricing|prices|plans/.test(x)),
      address: ld.types.some(t => /PostalAddress|LocalBusiness/i.test(t)),
    },
    signals: trustSignals({ raw: h, bodyHtml, text, headings, anchors, ld, robotsMeta }),
  };
}

// About 1 homepage in 8 is over 600 KB, and the footer (phone, hours, social links, policies) comes last.
const HTML_BYTES = 2_500_000;
const RETRYABLE = new Set(["timeout", "network", "refused"]);

const bare = h => String(h).toLowerCase().replace(/^www\./, "");
/**
 * Does the page load WordPress assets from its OWN site? A relative /wp-content/ or /wp-includes/ URL, a same-host
 * absolute one, or a WordPress <meta generator>. A third-party image hosted on someone else's WordPress site
 * (e.g. a partner logo at https://partner.com/wp-content/...) must NOT make this site look like WordPress.
 */
function wpSelfHosted(h, host) {
  for (const m of h.matchAll(/["'(]([^"'()\s>]*\/wp-(?:content|includes)\/)/gi)) {
    const ref = m[1];
    if (/^(?:\/wp-|wp-|\.{1,2}\/)/i.test(ref)) return true; // relative / root-relative path on this site
    try { if (host && bare(new URL(ref).hostname) === bare(host)) return true; } catch { /* not an absolute URL */ }
  }
  return false;
}

/** Website platforms we can recognise from the homepage, checked in order (first match wins). */
const PLATFORMS = [
  ["Shopify", (h, hd) => /cdn\.shopify\.com|Shopify\.theme/i.test(h) || "x-shopid" in hd || /shopify/i.test(hd["powered-by"] || "")],
  ["Wix", (h, hd, host, gen) => /static\.wixstatic\.com|wix-bolt/i.test(h) || /Wix/i.test(gen) || "x-wix-request-id" in hd],
  ["Squarespace", (h, hd, host, gen) => /static1\.squarespace\.com/i.test(h) || /Squarespace/i.test(gen)],
  ["Webflow", (h, hd, host, gen) => /data-wf-page|assets\.website-files\.com/i.test(h) || /Webflow/i.test(gen)],
  ["Framer", (h, hd, host, gen) => /framerusercontent\.com/i.test(h) || /Framer/i.test(gen)],
  ["WordPress", (h, hd, host, gen) => /WordPress/i.test(gen) || wpSelfHosted(h, host) || /wp-json/i.test(hd.link || "")],
  ["Blogger", (h, hd, host, gen) => /\.blogspot\.com\//i.test(h) || /Blogger/i.test(gen)],
  ["Next.js", (h, hd) => /\/_next\/static\//.test(h) || /next\.js/i.test(hd["x-powered-by"] || "")],
];
/**
 * "WordPress", "Shopify", ... or null when we can't tell (custom-built sites usually). `host` is the page's own
 * hostname, used to tell a site's own platform assets from third-party ones it merely links to.
 */
export function detectPlatform(html, headers = {}, host = null) {
  const h = String(html || "").slice(0, 300_000), hd = {};
  for (const [k, v] of Object.entries(headers || {})) hd[k.toLowerCase()] = String(v);
  const gen = tags(finished(h), "meta").filter(m => /^generator$/i.test(m.name || "")).map(m => m.content || "").join(" ");
  return PLATFORMS.find(([, test]) => test(h, hd, host, gen))?.[0] || null;
}

/**
 * Fetches one page for the crawler and extracts it. Retries once on a timeout, dropped connection or
 * 5xx; never on errors a retry can't fix (certificate, DNS, private address, redirect loop).
 * Returns { url, final_url, status, chain, redirects, content_type, page (null unless HTML), error, ms }, plus the
 * page's html when keepHtml is set (the free check reads the homepage's business details from it).
 */
export async function fetchPageRecord(url, { ms = 10000, retries = 1, keepHtml = false } = {}) {
  const started = Date.now();
  let r;
  for (let attempt = 0; attempt <= retries; attempt++) {
    r = await fetchPublic(url, ms, { maxBytes: HTML_BYTES });
    const retryable = r.status >= 500 || (r.status === 0 && RETRYABLE.has(r.error));
    if (!retryable) break;
    if (attempt < retries) await new Promise(res => setTimeout(res, 800));
  }
  const ct = r.headers["content-type"] || "";
  const html = r.ok && /html|xml/i.test(ct) && /<html|<head|<body|<title/i.test(r.text.slice(0, 5000));
  return {
    url, final_url: r.finalUrl, status: r.status, chain: r.chain, redirects: Math.max(0, r.chain.length - 1),
    content_type: ct.split(";")[0] || null, headers: r.headers,
    page: html ? { ...extractPage(r.text, r.finalUrl), platform: detectPlatform(r.text, r.headers, (() => { try { return new URL(r.finalUrl).hostname; } catch { return null; } })()) } : null,
    error: r.error || null,
    ms: Date.now() - started,
    ...(keepHtml && html ? { html: r.text } : {}),
  };
}
