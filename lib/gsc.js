// Google Search Console: a customer connects their own Search Console, and the dashboard shows their real Google
// searches (queries, clicks, impressions, average position) for the last 28 days. Nothing here estimates: when
// Search Console isn't connected or has no data, we say so.
//
// Flow: GET /api/sites/:id/gsc/connect → Google consent (scope webmasters.readonly, offline) → GET /api/gsc/callback.
// The refresh token is stored encrypted (AES-GCM, key derived from GOOGLE_CLIENT_SECRET, which never leaves the
// server). Results are cached for 12 hours per site, so the dashboard doesn't call Google on every visit.
//
// Needs, in Google Cloud (same OAuth client as "Sign in with Google"): the Search Console API enabled, the scope
// .../auth/webmasters.readonly on the consent screen, and <SITE_URL>/api/gsc/callback as an authorized redirect URI.

export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const API = "https://www.googleapis.com/webmasters/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CACHE_MS = 12 * 3600_000;
const DAY = 86400_000;

const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function key(env) {
  if (!env.GOOGLE_CLIENT_SECRET) throw new Error("Google isn't configured.");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`heyranks-gsc-token|${env.GOOGLE_CLIENT_SECRET}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function sealToken(env, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), new TextEncoder().encode(token));
  return `v1.${b64(iv)}.${b64(ct)}`;
}
export async function openToken(env, sealed) {
  const [v, iv, ct] = String(sealed || "").split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("bad token");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(env), unb64(ct)));
}

async function accessToken(env, refreshToken) {
  const r = await fetch(TOKEN_URL, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: refreshToken, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const e = new Error(j.error === "invalid_grant" ? "revoked" : `token ${r.status}`);
    e.revoked = j.error === "invalid_grant";
    throw e;
  }
  return j.access_token;
}

async function gget(path, at, init = {}) {
  const r = await fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${at}`, "content-type": "application/json", ...(init.headers || {}) }, signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
  return j;
}

/**
 * The Search Console property that covers this hostname, from the ones the Google account can see:
 * a domain property (sc-domain:example.com) first, then a URL-prefix property for the exact host.
 */
export function pickProperty(entries, hostname) {
  const host = String(hostname).toLowerCase().replace(/^www\./, "");
  const usable = (entries || []).filter(e => e.permissionLevel !== "siteUnverifiedUser").map(e => e.siteUrl);
  const domain = usable.find(u => u.toLowerCase() === `sc-domain:${host}`) ||
    usable.find(u => u.toLowerCase().startsWith("sc-domain:") && host.endsWith(`.${u.slice(10).toLowerCase()}`));
  if (domain) return domain;
  const prefix = usable.filter(u => /^https?:\/\//i.test(u)).find(u => {
    try { return new URL(u).hostname.toLowerCase().replace(/^www\./, "") === host; } catch { return false; }
  });
  return prefix || null;
}

export async function findProperty(env, refreshToken, hostname) {
  const at = await accessToken(env, refreshToken);
  const list = await gget("/sites", at);
  return { property: pickProperty(list.siteEntry, hostname), count: (list.siteEntry || []).length };
}

const ymd = ms => new Date(ms).toISOString().slice(0, 10);
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

/** Last 28 days (Search Console data lags ~2 days): totals, a daily series and the top 25 searches. */
export async function fetchPerformance(env, refreshToken, property, now = Date.now()) {
  const at = await accessToken(env, refreshToken);
  const end = ymd(now - 2 * DAY), start = ymd(now - 29 * DAY);
  const q = body => gget(`/sites/${encodeURIComponent(property)}/searchAnalytics/query`, at, { method: "POST", body: JSON.stringify({ startDate: start, endDate: end, ...body }) });
  const [byDay, byQuery, byPage] = await Promise.all([
    q({ dimensions: ["date"], rowLimit: 40 }),
    q({ dimensions: ["query"], rowLimit: 25 }),
    q({ dimensions: ["page"], rowLimit: 10 }),
  ]);
  const days = (byDay.rows || []).map(r => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions }));
  const clicks = days.reduce((s, d) => s + d.clicks, 0), impressions = days.reduce((s, d) => s + d.impressions, 0);
  // Average position weighted by impressions, as Search Console reports it.
  const posW = (byDay.rows || []).reduce((s, r) => s + r.position * r.impressions, 0);
  const row = r => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: round(r.ctr * 100), position: round(r.position) });
  return {
    property, start, end,
    totals: { clicks, impressions, ctr: impressions ? round(clicks / impressions * 100) : 0, position: impressions ? round(posW / impressions) : null },
    days,
    queries: (byQuery.rows || []).map(row),
    pages: (byPage.rows || []).map(row),
  };
}

/**
 * Whether Google has each address in its index (URL Inspection API, same read-only permission).
 * Returns [{ url, verdict, state, last_crawl, google_canonical }]; an address Google wouldn't answer for is left out.
 */
export async function inspectUrls(env, refreshToken, property, urls) {
  const at = await accessToken(env, refreshToken);
  const rows = await Promise.all(urls.map(async url => {
    try {
      const r = await fetch("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
        method: "POST", headers: { authorization: `Bearer ${at}`, "content-type": "application/json" },
        body: JSON.stringify({ inspectionUrl: url, siteUrl: property }), signal: AbortSignal.timeout(20_000),
      });
      const x = r.ok ? (await r.json()).inspectionResult?.indexStatusResult : null;
      if (!r.ok) console.warn(`[gsc] inspect answered HTTP ${r.status}`);
      return x?.verdict && x.verdict !== "VERDICT_UNSPECIFIED"
        ? { url, verdict: x.verdict, state: x.coverageState || "", last_crawl: x.lastCrawlTime || null, google_canonical: x.googleCanonical || null } : null;
    } catch { return null; }
  }));
  return rows.filter(Boolean);
}

export const GSC_CACHE_MS = CACHE_MS;
