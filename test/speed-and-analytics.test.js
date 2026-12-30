// The speed test runs on the address visitors end up on, and analytics started by a site's own script file is found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectSite } from "../lib/scan.js";
import { parsePageSpeed } from "../lib/providers.js";

const SITE = "93.184.216.61", tested = [];
let script = "";
globalThis.fetch = async url => {
  const u = new URL(String(url));
  if (u.hostname === "www.googleapis.com") { tested.push(u.searchParams.get("url")); return Response.json({ lighthouseResult: {} }); }
  if (u.hostname !== SITE) return new Response("unavailable", { status: 503 });
  if (u.pathname === "/") return new Response(null, { status: 308, headers: { location: `https://${SITE}/home` } });
  if (u.pathname === "/home") return new Response('<!doctype html><html lang="en"><head><title>Acme</title></head><body><h1>Acme</h1><script src="/site.js" defer></script></body></html>', { headers: { "content-type": "text/html" } });
  if (u.pathname === "/site.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
  return new Response("not found", { status: 404 });
};
const scan = () => collectSite(SITE, {}, { tls: async () => null });

test("the speed test uses the final address, not the one that redirects", async () => {
  await scan();
  assert.deepEqual(tested, [`https://${SITE}/home`]);
});

test("analytics loaded by the site's own script file counts; a script without it doesn't", async () => {
  assert.deepEqual((await scan()).home.page.analytics, []);
  script = 's.src = "https://www.googletagmanager.com/gtag/js?id=" + id;';
  assert.deepEqual((await scan()).home.page.analytics, ["Google Analytics / Tag Manager"]);
});

test("analytics seen loading during the speed test counts", () => {
  const items = [{ url: "https://example.com/" }, { url: "https://plausible.io/js/script.js" }];
  assert.deepEqual(parsePageSpeed({ lighthouseResult: { audits: { "network-requests": { details: { items } } } } }, "mobile").analytics, ["Plausible"]);
});
