// Google Business Profile audit (lib/gbp.js) against fake Places API responses. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gbpChecks, gbpModule, summarizePlace, isPlaceId } from "../lib/gbp.js";

async function withFetch(handler, fn) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null }); return handler(String(url), init); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}
const res = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ENV = { GOOGLE_PLACES_API_KEY: "k" };

const SELF = {
  id: "ChIJself000000000001", displayName: { text: "Sunrise Dental" }, websiteUri: "https://www.sunrisedental.in/",
  formattedAddress: "Patia, Bhubaneswar", addressComponents: [{ longText: "Bhubaneswar", types: ["locality", "political"] }],
  businessStatus: "OPERATIONAL", primaryType: "dental_clinic", primaryTypeDisplayName: { text: "Dental clinic" },
  rating: 4.6, userRatingCount: 12, photos: [{}, {}, {}], nationalPhoneNumber: "098765 43210",
};
const PEERS = [
  { id: "ChIJself000000000001", displayName: { text: "Sunrise Dental" }, rating: 4.6, userRatingCount: 12, photos: [{}] },
  { id: "ChIJpeer000000000001", displayName: { text: "A Dental" }, rating: 4.8, userRatingCount: 140, photos: Array(10).fill({}) },
  { id: "ChIJpeer000000000002", displayName: { text: "B Dental" }, rating: 4.4, userRatingCount: 60, photos: Array(10).fill({}) },
];

test("checks: flags missing hours, few photos and reviews behind rivals; passes the rest", () => {
  const r = gbpChecks(summarizePlace(SELF), [{ reviews: 140, rating: 4.8 }, { reviews: 60, rating: 4.4 }], "sunrisedental.in");
  const by = Object.fromEntries(r.checks.map(c => [c.id, c]));
  assert.equal(by.open.ok, true);
  assert.equal(by.website.ok, true);
  assert.equal(by.phone.ok, true);
  assert.equal(by.hours.ok, false);
  assert.equal(by.category.ok, true);
  assert.equal(by.photos.ok, false);
  assert.equal(by.reviews.ok, false);
  assert.match(by.reviews.actual, /median is 100/);
  assert.equal(by.rating.ok, true);
  assert.equal(r.score, 63);
  assert.ok(r.checks.filter(c => !c.ok).every(c => c.fix));
});

test("checks: a listing pointing at another domain or marked closed fails", () => {
  const p = summarizePlace({ ...SELF, websiteUri: "https://www.facebook.com/sunrise", businessStatus: "CLOSED_TEMPORARILY" });
  const by = Object.fromEntries(gbpChecks(p, [], "sunrisedental.in").checks.map(c => [c.id, c]));
  assert.equal(by.website.ok, false);
  assert.equal(by.open.ok, false);
  assert.match(by.open.actual, /closed temporarily/);
});

test("module: finds the listing by website match, reads it and nearby rivals, charges each call", async () => {
  const charged = [];
  const out = await withFetch(async (url, init) => {
    if (url.endsWith("places:searchText")) {
      const q = JSON.parse(init.body).textQuery;
      if (q.startsWith("Dental clinic in")) return res({ places: PEERS });
      return res({ places: [{ id: "ChIJother00000000001", websiteUri: "https://sunrise-dental.com/" }, { id: SELF.id, websiteUri: "https://sunrisedental.in/" }] });
    }
    if (url.includes("/places/ChIJself")) return res(SELF);
    return res({}, 404);
  }, async calls => {
    const m = await gbpModule(ENV, { brand: "Sunrise Dental", hostname: "www.sunrisedental.in", marketLabel: "India", regionCode: "IN" }, e => charged.push(e));
    assert.equal(calls.length, 3);
    assert.equal(calls[0].init.headers["X-Goog-Api-Key"], "k");
    assert.equal(calls[0].body.regionCode, "IN");
    return m;
  });
  assert.equal(out.status, "ok");
  assert.equal(out.data.matched_by, "search");
  assert.equal(out.data.place.id, SELF.id);
  assert.equal(out.data.peers.length, 2, "the business itself is not its own rival");
  assert.equal(charged.length, 3);
});

test("module: no listing linking to the site's domain means unavailable, never a lookalike", async () => {
  const out = await withFetch(async () => res({ places: [{ id: "ChIJother00000000001", websiteUri: "https://sunrise-dental.com/" }] }),
    () => gbpModule(ENV, { brand: "Sunrise Dental", hostname: "sunrisedental.in" }, () => {}));
  assert.equal(out.status, "unavailable");
  assert.match(out.message, /Place ID/);
});

test("module: saved Place ID skips the search; API errors become a friendly error", async () => {
  await withFetch(async url => url.includes("/places/") ? res(SELF) : res({ places: [] }), async calls => {
    const m = await gbpModule(ENV, { placeId: SELF.id, hostname: "sunrisedental.in" }, () => {});
    assert.equal(m.data.matched_by, "place_id");
    assert.ok(calls[0].url.includes(`/places/${SELF.id}`));
  });
  const err = await withFetch(async () => res({ error: { message: "API key not valid" } }, 400), () => gbpModule(ENV, { placeId: SELF.id, hostname: "x.in" }, () => {}));
  assert.equal(err.status, "error");
  assert.equal((await gbpModule({}, { hostname: "x.in" })).status, "unavailable");
});

test("place id validation", () => {
  assert.ok(isPlaceId("ChIJN1t_tDeuEmsRUsoyG83frY4"));
  assert.ok(!isPlaceId("https://maps.app.goo.gl/abc"));
  assert.ok(!isPlaceId("short"));
});
