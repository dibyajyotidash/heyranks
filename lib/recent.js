/**
 * "Recently checked with HeyRanks" on the home page: real free checks, without saying whose they are. The kind of
 * business is always one of the fixed labels below, never the AI's own words, and a check that fits none is left out.
 */
const KINDS = [
  [/dent(al|ist)|orthodont/, "A dental clinic"], [/veterinar|\bvets?\b|pet (clinic|hospital|care)/, "A vet clinic"],
  [/hospital|clinic|doctor|physio|dermatolog|healthcare/, "A clinic"], [/pharmac|chemist/, "A pharmacy"],
  [/tuition|tutor|coaching|training|institute|course|e-?learning|education|school|academy/, "An education business"],
  [/logistic|cargo|freight|courier|packers|movers|shipping/, "A logistics firm"],
  [/\bcabs?\b|taxi|car (rental|hire)/, "A cab and car rental firm"], [/travel|\btours?\b|tour operator/, "A travel agency"],
  [/hotel|resort|homestay|guest ?house/, "A hotel"], [/restaurant|\bcaf[eé]\b|bakery|cater/, "A restaurant or café"],
  [/real estate|property|realt|builder|construction|contractor/, "A property or building firm"], [/architect|interior/, "An interior design firm"],
  [/law firm|lawyer|legal|advocate/, "A law firm"], [/account|audit|tax|\bca firm\b|bookkeep|company (registration|secretary)|compliance/, "An accounting firm"],
  [/insurance|\bloans?\b|financ|invest|mortgage/, "A finance business"], [/market(ing)? agency|digital marketing|\bseo\b|advertis|branding/, "A marketing agency"],
  [/web(site)? (design|develop)|software development|app develop|it (services|company|consult)|ai development/, "A web and software company"],
  [/software|saas|\bapp\b|platform|online tool|\btool\b/, "A software product"], [/packag|print/, "A packaging and printing firm"],
  [/manufactur|industrial|engineering|supplier|wholesale/, "A manufacturer or supplier"], [/\bgym\b|fitness|yoga/, "A fitness business"],
  [/salon|\bspa\b|beauty|cosmetic|skincare/, "A beauty business"], [/wedding|event|photograph|gift/, "An events and gifts business"],
  [/store|\bshop\b|retail|e-?commerce|clothing|furniture|jewel/, "A shop"], [/consult/, "A consulting firm"],
];
// Big names and sites that aren't a business a visitor would compare with. A person testing them isn't a customer.
const SKIP = /(^|\.)(google|instagram|facebook|youtube|linkedin|twitter|x|whatsapp|amazon|flipkart|apple|microsoft|openai|chatgpt|wikipedia|reddit|netflix|bookmyshow|freelancer|fiverr|upwork|heygen|smytten|deathclock|slopaganda|heyrank|hyranks|zomato|swiggy|justdial|indiamart)\.[a-z.]+$|\.(edu|gov|ac|mil)(\.[a-z]{2})?$|\.(vercel\.app|netlify\.app|github\.io)$/;
const MIN = 5, MAX = 12;

const squash = s => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** rows: { hostname, score, ai }, newest first. Returns up to 12 { label, score }, or none when there are fewer than 5. */
export function recentChecks(rows) {
  const seen = new Set(), out = [];
  for (const r of rows) {
    const host = String(r.hostname || "").toLowerCase().replace(/^www\./, "");
    if (!Number.isFinite(r.score) || r.score <= 0 || seen.has(host) || SKIP.test(host)) continue;
    let ai = null;
    try { ai = JSON.parse(r.ai); } catch { /* no usable answer */ }
    const kind = KINDS.find(([re]) => re.test(String(ai?.business_type || "").toLowerCase()))?.[1];
    if (!kind) continue;
    seen.add(host);
    // A place that is part of the business's own name or address would give it away.
    const city = String(ai.city || "").trim(), c = squash(city);
    const safe = /^\p{L}[\p{L} '-]{2,24}$/u.test(city) && !squash(host).includes(c) && !squash(ai.brand).includes(c) && !(squash(ai.brand).length > 2 && c.includes(squash(ai.brand)));
    out.push({ label: safe ? `${kind} in ${city}` : kind, score: Math.round(r.score) });
    if (out.length === MAX) break;
  }
  return out.length < MIN ? [] : out;
}
