// Sales and free checks reported to Google Ads: who gets the tag, and what each sends. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { handleApi } from "../lib/api.js";

const ads = async (country, env = {}) => (await (await handleApi(new Request("https://heyranks.test/api/config",
  { headers: country ? { "x-vercel-ip-country": country } : {} }), env, { waitUntil() {} }, "config")).json()).analytics.google_ads;

test("the Google Ads tag goes only to countries the ads run in, and never to previews", async () => {
  for (const c of ["IN", "US", "CA", "AU", "NZ", "SG", "ZA"]) assert.match((await ads(c)).id, /^AW-\d+$/, c);
  for (const c of ["GB", "DE", "FR", "CH", null]) assert.equal(await ads(c), null, String(c));
  assert.equal(await ads("US", { VERCEL_ENV: "preview" }), null);
  assert.deepEqual(await ads("US", { GOOGLE_ADS_ID: "AW-1", GOOGLE_ADS_PURCHASE_LABEL: "abc", GOOGLE_ADS_FREE_CHECK_LABEL: "def" }), { id: "AW-1", purchase: "abc", free_check: "def" });
});

// Runs assets/track.js against a stand-in browser and returns what it told Google.
async function track(google_ads, events) {
  const store = new Map(), el = () => ({ dataset: {}, append() {} });
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const window = { hrPrice: { ready: Promise.resolve({ analytics: { ga4: "G-TEST", google_ads } }) } };
  const location = new URL("https://www.heyranks.com/payment?order_id=o1");
  const document = { referrer: "", visibilityState: "visible", addEventListener() {}, createElement: el, head: el(), querySelectorAll: () => [], documentElement: {}, body: {} };
  const ctx = { window, document, location, URL, URLSearchParams, crypto, performance, console, sessionStorage: storage, localStorage: storage, navigator: { sendBeacon: () => true, userAgent: "x" },
    fetch: async () => new Response(null, { status: 204 }), addEventListener() {}, setInterval() {}, setTimeout() {}, innerHeight: 800, innerWidth: 1200, screen: {}, Blob, history: {} };
  window.sessionStorage = storage; window.localStorage = storage;
  vm.runInNewContext(readFileSync("assets/track.js", "utf8"), ctx);
  events.forEach(e => window.hrEvent(...e));
  await new Promise(r => setImmediate(r));
  return JSON.parse(JSON.stringify(window.dataLayer.map(a => [...a])));
}
const PAID = ["purchase", { transaction_id: "o1", value: 29, currency: "USD", plan: "180day" }];

test("a paid order is counted in Google Ads once, with its number and amount only", async () => {
  const sent = await track({ id: "AW-123", purchase: "la-Bel_1" }, [["sign_up", { method: "email" }], PAID]);
  assert.deepEqual(sent.filter(a => a[1] === "conversion"), [["event", "conversion", { send_to: "AW-123/la-Bel_1", transaction_id: "o1", value: 29, currency: "USD" }]]);
  assert.equal(sent.find(a => a[0] === "config" && a[1] === "AW-123")[2].allow_ad_personalization_signals, false);
});

test("a finished free check is counted in Google Ads without the website or its result", async () => {
  const sent = await track({ id: "AW-123", purchase: "buy", free_check: "chk" }, [["scan_completed", { site: "secret.example", score: 71 }], ["scan_blocked", { site: "secret.example" }], ["ai_check", { site: "secret.example", mentioned: true }]]);
  const counted = ["event", "conversion", { send_to: "AW-123/chk" }];
  assert.deepEqual(sent.filter(a => a[1] === "conversion"), [counted, counted]); // Google Ads keeps one per ad click
  assert.ok(!JSON.stringify(sent).includes("secret.example"));
  // The details (score, whether AI named them) go to Analytics alone.
  for (const a of sent.filter(a => a[0] === "event" && a[1] !== "conversion")) assert.equal(a[2].send_to, "G-TEST", a[1]);
});

test("without the Google Ads tag, a paid order still reaches Analytics and nothing else", async () => {
  const sent = await track(null, [PAID]);
  assert.ok(sent.some(a => a[0] === "event" && a[1] === "purchase"));
  assert.ok(!JSON.stringify(sent).includes("AW-") && !sent.some(a => a[1] === "conversion"));
});
