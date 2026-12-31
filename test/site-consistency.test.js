// The public pages must agree with each other on price, refund and address, and set no tracking cookies where consent is needed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { handleApi } from "../lib/api.js";

const pages = readdirSync(".").filter(f => f.endsWith(".html")).map(f => [f, readFileSync(f, "utf8")]);

test("no page has an old or typed-in HeyRanks price: they all come from lib/plans.js", () => {
  for (const [f, s] of pages) assert.doesNotMatch(s, /₹\s?(849|764(\.70)?|2,?549|999|4,?999)\b|\$(9|29|30|59)\b(?![\d,.]*\d)/, f);
});

test("every page tells the same refund story", () => {
  for (const [f, s] of pages) {
    assert.doesNotMatch(s, /180-day results|results guarantee|refunds are made in INR/i, f);
    for (const m of s.matchAll(/(\d+)-day money-back/g)) assert.equal(m[1], "14", f);
  }
  for (const f of ["refund.html", "terms.html", "about.html", "pricing.html", "how-it-works.html"]) assert.match(readFileSync(f, "utf8"), /within (<b>)?14 days/, f);
});

test("canonical addresses all use www.heyranks.com", () => {
  for (const [f, s] of pages) for (const m of s.matchAll(/rel="canonical" href="([^"]+)"/g)) assert.match(m[1], /^https:\/\/www\.heyranks\.com\//, f);
});

test("Google Analytics and the Meta Pixel aren't loaded where cookies need consent first", async () => {
  const tags = async c => (await (await handleApi(new Request("https://heyranks.test/api/config", { headers: c ? { "x-vercel-ip-country": c } : {} }), { META_PIXEL_ID: "123" }, { waitUntil() {} }, "config")).json()).analytics;
  for (const c of ["DE", "FR", "GB", "CH", "NO"]) { const a = await tags(c); assert.equal(a.ga4, null, c); assert.equal(a.meta_pixel, null, c); }
  for (const c of ["IN", "US", null]) { const a = await tags(c); assert.match(a.ga4, /^G-/, String(c)); assert.equal(a.meta_pixel, "123"); }
});
