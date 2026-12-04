/**
 * Google Business Profile audit (Feature 3), read through Google Places API (New).
 *
 * Why Places and not the Business Profile API: the Business Profile API needs the owner's OAuth consent and
 * Google's approval for API access. Places API (New) needs one API key and reads the public listing that
 * Google Maps, AI Overviews and Gemini show, which is what we want to audit, and it can read rivals' listings too.
 *
 * Setup: GOOGLE_PLACES_API_KEY (or GOOGLE_API_KEY) with "Places API (New)" enabled on the Google Cloud project.
 * Optional: GBP_CALL_USD, the cost we record per Places request (default 0.035, a conservative estimate).
 *
 * Cost: at most 3 requests per audit (find the listing, read it, read nearby rivals), and audit.js reuses the
 * result for 27 days on weekly audits, so normally 3 requests per site per month.
 *
 * Module shape (same as providers.js):
 *   { status: "ok" | "unavailable" | "error", source, fetched_at, data, message }
 */
import { organizationalDomain } from "./domain.js";

const SOURCE = "Google Places API";
const API = "https://places.googleapis.com/v1";
const now = () => new Date().toISOString();
const unavailable = message => ({ status: "unavailable", source: SOURCE, fetched_at: now(), data: null, message });

/** Listing fields we read. The photos array is capped at 10 by Google, so "10" means "10 or more". */
const PLACE_FIELDS = ["id", "displayName", "formattedAddress", "addressComponents", "nationalPhoneNumber", "internationalPhoneNumber",
  "websiteUri", "regularOpeningHours", "businessStatus", "primaryType", "primaryTypeDisplayName", "types", "rating",
  "userRatingCount", "photos", "googleMapsUri"];
const PEER_FIELDS = ["id", "displayName", "websiteUri", "rating", "userRatingCount", "photos", "regularOpeningHours", "googleMapsUri"];
const GENERIC_TYPES = new Set(["establishment", "point_of_interest", "store", "premise", "general_contractor"]);
export const PHOTO_TARGET = 10;

export const gbpKey = env => env?.GOOGLE_PLACES_API_KEY || env?.GOOGLE_API_KEY || null;
export const gbpConfigured = env => !!gbpKey(env);

/** A Places ID as Google issues it (ChIJ…, GhIJ…), not a Maps URL or a CID. */
export const isPlaceId = s => typeof s === "string" && /^[A-Za-z0-9_-]{16,300}$/.test(s.trim());

async function places(env, path, { method = "GET", fields, body = null, charge, operation }) {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "X-Goog-Api-Key": gbpKey(env), "X-Goog-FieldMask": fields.join(","), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json().catch(() => ({}));
  charge?.({ provider: "google_places", operation, units: 1, cost_usd: r.ok ? Number(env.GBP_CALL_USD ?? 0.035) || 0 : 0, ok: r.ok });
  if (!r.ok) throw new Error(j?.error?.message || `Google Places returned ${r.status}`);
  return j;
}

const textSearch = (env, query, fields, charge, { pageSize = 5, regionCode } = {}) =>
  places(env, "places:searchText", { method: "POST", fields: fields.map(f => `places.${f}`), body: { textQuery: query, pageSize, ...(regionCode ? { regionCode } : {}) }, charge, operation: "gbp_search" })
    .then(j => j.places || []);

const sameDomain = (uri, domain) => {
  try { const h = new URL(uri).hostname; return !!uri && (organizationalDomain(h) || h) === domain; } catch { return false; }
};
const locality = place => (place.addressComponents || []).find(c => c.types?.includes("locality"))?.longText
  || (place.addressComponents || []).find(c => c.types?.includes("administrative_area_level_2"))?.longText || null;
const median = xs => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const name = p => p.displayName?.text || p.name || "";

/** Compact form of a listing for storage and display. */
export function summarizePlace(p) {
  return {
    id: p.id, name: name(p), address: p.formattedAddress || null, maps_url: p.googleMapsUri || null,
    phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null, website: p.websiteUri || null,
    status: p.businessStatus || null, category: p.primaryTypeDisplayName?.text || null, primary_type: p.primaryType || null,
    types: p.types || [], rating: p.rating ?? null, reviews: p.userRatingCount ?? 0, photos: (p.photos || []).length,
    has_hours: !!(p.regularOpeningHours?.periods?.length || p.regularOpeningHours?.weekdayDescriptions?.length),
    locality: locality(p),
  };
}

/**
 * The profile checks. Pure, so it's unit-tested without the network.
 * Returns [{ id, label, ok, actual, fix }] and a 0–100 score (share of checks passed, rounded).
 */
export function gbpChecks(place, peers = [], domain = null) {
  const peerReviews = median(peers.map(p => p.reviews));
  const peerRating = median(peers.map(p => p.rating).filter(r => r !== null));
  const checks = [];
  const add = (id, label, ok, actual, fix) => checks.push({ id, label, ok: !!ok, actual, fix: ok ? null : fix });

  add("open", "Listing shows the business as open", place.status === "OPERATIONAL" || !place.status,
    place.status === "OPERATIONAL" || !place.status ? "Operational" : `Google shows: ${String(place.status).replace(/_/g, " ").toLowerCase()}`,
    "If you're open, mark the business as open in Google Business Profile (Edit profile → Opening date / Close or remove). AI assistants won't recommend a business Google lists as closed.");
  add("website", "Website on the listing points to your site", place.website && (!domain || sameDomain(place.website, domain)),
    place.website ? place.website : "No website on the listing",
    domain ? `Set the website field to https://${domain}/ in Google Business Profile → Edit profile → Contact.` : "Add your website in Google Business Profile → Edit profile → Contact.");
  add("phone", "Phone number listed", !!place.phone, place.phone || "No phone number",
    "Add a phone number customers can call (Edit profile → Contact). Use the same number as on your website.");
  add("hours", "Opening hours listed", place.has_hours, place.has_hours ? "Hours set" : "No opening hours",
    "Add regular opening hours, and special hours for holidays (Edit profile → Hours). Assistants answer \"is it open now?\" from these.");
  add("category", "Specific primary category", place.primary_type && !GENERIC_TYPES.has(place.primary_type),
    place.category || place.primary_type || "No category",
    "Pick the most specific primary category that describes what you do (e.g. \"Dental clinic\", not \"Clinic\"), and add 2–4 secondary categories.");
  add("photos", `At least ${PHOTO_TARGET} photos`, place.photos >= PHOTO_TARGET, place.photos >= PHOTO_TARGET ? `${PHOTO_TARGET}+ photos` : `${place.photos} photo${place.photos === 1 ? "" : "s"}`,
    "Upload real photos: outside (so people recognise the entrance), inside, team, and your work or products. Add a few new ones every month.");
  add("reviews", peerReviews !== null ? "Reviews keep up with nearby rivals" : "At least 20 reviews",
    peerReviews !== null ? place.reviews >= peerReviews : place.reviews >= 20,
    peerReviews !== null ? `${place.reviews} reviews; nearby rivals' median is ${Math.round(peerReviews)}` : `${place.reviews} reviews`,
    "Ask every happy customer for a Google review: send your review link (Business Profile → Ask for reviews) on WhatsApp after each visit. Reply to every review, good or bad.");
  add("rating", "Rating of 4.0 or better", place.rating === null ? false : place.rating >= 4 && (peerRating === null || place.rating >= peerRating - 0.3),
    place.rating === null ? "No rating yet" : `${place.rating.toFixed(1)}★${peerRating !== null ? `; rivals' median ${peerRating.toFixed(1)}★` : ""}`,
    "Reply politely to low reviews and fix what they complain about. More recent reviews from happy customers lift the average.");
  const score = Math.round(100 * checks.filter(c => c.ok).length / checks.length);
  return { checks, score, peer_median: { reviews: peerReviews, rating: peerRating } };
}

/**
 * Finds and audits the site's Google Business Profile, plus up to 5 nearby rivals in the same category.
 * placeId: the owner's Place ID if saved; otherwise we search by business name and only accept a listing
 * whose website is on the site's own domain (never a lookalike listing).
 */
export async function gbpModule(env, { placeId = null, brand = null, hostname, marketLabel = null, regionCode = null }, charge) {
  if (!gbpConfigured(env)) return unavailable("Google Business Profile checks aren't switched on for this report yet.");
  const domain = organizationalDomain(hostname) || hostname;
  try {
    let id = isPlaceId(placeId) ? placeId.trim() : null;
    let matched_by = id ? "place_id" : null;
    if (!id) {
      const query = [brand || domain.split(".")[0], marketLabel].filter(Boolean).join(" ");
      const found = await textSearch(env, query, ["id", "displayName", "websiteUri"], charge, { pageSize: 5, regionCode });
      const hit = found.find(p => sameDomain(p.websiteUri, domain));
      if (!hit) return unavailable(`We couldn't find a Google Business Profile that links to ${domain}. Paste your Place ID in the report settings, or add your website to your profile.`);
      id = hit.id; matched_by = "search";
    }
    const raw = await places(env, `places/${encodeURIComponent(id)}`, { fields: PLACE_FIELDS, charge, operation: "gbp_details" });
    const place = summarizePlace(raw);

    let peers = [];
    if (place.category && place.locality) {
      const near = await textSearch(env, `${place.category} in ${place.locality}`, PEER_FIELDS, charge, { pageSize: 6, regionCode });
      peers = near.filter(p => p.id !== place.id).slice(0, 5).map(summarizePlace)
        .map(p => ({ id: p.id, name: p.name, rating: p.rating, reviews: p.reviews, photos: p.photos, has_hours: p.has_hours, website: p.website, maps_url: p.maps_url }));
    }
    const result = gbpChecks(place, peers, domain);
    return { status: "ok", source: SOURCE, fetched_at: now(), message: null,
      data: { place, peers, ...result, matched_by, query_area: place.locality } };
  } catch (err) {
    console.error("[gbp]", err?.message || err);
    return { status: "error", source: SOURCE, fetched_at: now(), data: null, message: "Couldn't read your Google Business Profile this time. We'll try again next audit." };
  }
}
