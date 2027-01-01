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

test("the HeyRanks Meta Pixel is on by default, but never on preview deployments", async () => {
  const pixel = async env => (await (await handleApi(new Request("https://heyranks.test/api/config", { headers: { "x-vercel-ip-country": "IN" } }), env, { waitUntil() {} }, "config")).json()).analytics.meta_pixel;
  assert.match(await pixel({}), /^\d+$/);
  assert.equal(await pixel({ VERCEL_ENV: "preview" }), null);
  assert.match(readFileSync("privacy.html", "utf8"), /<li>Meta \(Facebook and Instagram\)/);
});

// Runs assets/track.js on a made-up page and returns what Meta's script would see.
async function onPage(href, referrer = "") {
  const { runInNewContext } = await import("node:vm");
  const location = new URL(href), noop = () => {};
  const document = { referrer, visibilityState: "visible", readyState: "complete", addEventListener: noop, head: { append: noop }, createElement: () => ({}), documentElement: {} };
  const w = { location, document, URL, URLSearchParams, Intl, Date, performance, crypto, Blob, console, screen: {}, navigator: { sendBeacon: () => true }, setTimeout: noop, setInterval: noop, addEventListener: noop, removeEventListener: noop,
    sessionStorage: { getItem: k => (k === "hr_cfg" ? JSON.stringify({ analytics: { meta_pixel: "123" } }) : "s"), setItem: noop }, history: { state: null, replaceState: (s, t, u) => { location.href = u; } } };
  w.window = w;
  runInNewContext(readFileSync("assets/track.js", "utf8"), w);
  await new Promise(r => setTimeout(r, 10));
  return { loaded: !!w.fbq, href: location.href, referrer: document.referrer };
}

test("Meta never sees an email, a sign-in or reset link, or the website someone typed", async () => {
  const b = "https://www.heyranks.com";
  assert.deepEqual(await onPage(`${b}/signup?plan=180day&website=a.com&email=x%40y.com&fbclid=f1`, `${b}/signup?website=a.com`), { loaded: true, href: `${b}/signup?plan=180day&fbclid=f1`, referrer: `${b}/signup` });
  assert.equal((await onPage(`${b}/payment?order_id=o1&email=x%40y.com`)).href, `${b}/payment?order_id=o1`);
  assert.equal((await onPage(`${b}/?utm_source=fb#scan`)).href, `${b}/?utm_source=fb#scan`);
  assert.equal((await onPage(`${b}/reset?token=secret`)).loaded, false);
  assert.equal((await onPage(`${b}/login?magic=secret`)).loaded, false);
});

test("FAQ data for search engines asks only questions the visitor can see on the page", () => {
  const plain = h => h.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/\W+/g, "");
  for (const [f, s] of pages) for (const m of s.matchAll(/"@type":\s*"Question",\s*"name":\s*("(?:[^"\\]|\\.)*")/g))
    assert.ok(plain(s).includes(plain(JSON.parse(m[1]))), `${f}: ${m[1]}`);
});

test("public pages have one main area and a named home link", () => {
  for (const [f, s] of pages) {
    if (/noindex/.test(s)) continue;
    assert.equal((s.match(/<main\b/g) || []).length, 1, f);
    for (const m of s.matchAll(/<a href="\/" class="logo"[^>]*>/g)) assert.match(m[0], /aria-label=/, f);
  }
});

test("links to a place on a page point at one that exists", () => {
  const byPath = new Map(pages.map(([f, s]) => [f === "index.html" ? "/" : `/${f.slice(0, -5)}`, s]));
  for (const [f, s] of pages) {
    if (/noindex/.test(s)) continue; // app pages build their sections with scripts
    for (const [, path, id] of s.matchAll(/<a\b[^>]*href="(\/[\w-]*)?#([\w-]+)"/g)) {
      const target = path ? byPath.get(path) : s;
      if (target && !/noindex/.test(target)) assert.ok(target.includes(`id="${id}"`), `${f}: ${path || ""}#${id}`);
    }
  }
});
