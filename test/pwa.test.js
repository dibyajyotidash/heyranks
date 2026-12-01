// Phone app (PWA): manifest, icons, head tags on every page, the build output and the service worker's rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import vm from "node:vm";

const pngSize = file => {
  const b = readFileSync(file);
  assert.equal(b.toString("ascii", 1, 4), "PNG", `${file} is a PNG`);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

test("manifest makes the site installable: standalone, start page in scope, any + maskable icons that exist", () => {
  const m = JSON.parse(readFileSync("manifest.webmanifest", "utf8"));
  assert.equal(m.display, "standalone");
  assert.ok(m.name && m.short_name.length <= 12, "short_name fits under a home-screen icon");
  assert.ok(m.start_url.startsWith(m.scope));
  const sizes = m.icons.map(i => `${i.purpose}:${i.sizes}`);
  for (const need of ["any:192x192", "any:512x512", "maskable:512x512"]) assert.ok(sizes.includes(need), need);
  for (const i of [...m.icons, ...m.shortcuts.flatMap(s => s.icons)]) assert.equal(pngSize("." + i.src), i.sizes, i.src);
  assert.equal(pngSize("apple-touch-icon.png"), "180x180");
});

test("every page links the manifest, the iOS home-screen icon and the app script", () => {
  const pages = readdirSync(".").filter(f => f.endsWith(".html") && f !== "offline.html");
  assert.ok(pages.length >= 14);
  const tags = [
    '<link rel="manifest" href="/manifest.webmanifest">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<script src="/assets/pwa.js" defer></script>',
  ];
  for (const f of pages) {
    const html = readFileSync(f, "utf8");
    for (const tag of tags) assert.ok(html.includes(tag), `${f} is missing ${tag}`);
  }
});

test("the build publishes the app files but not server code", () => {
  execFileSync(process.execPath, ["scripts/build-static.mjs"], { stdio: "ignore" });
  for (const f of ["sw.js", "manifest.webmanifest", "offline.html", "apple-touch-icon.png", "assets/pwa.js", "assets/icons/maskable-512.png"])
    assert.ok(existsSync(join("public", f)), `public/${f}`);
  assert.ok(!existsSync(join("public", "_worker.js")));
});

function loadWorker({ online }) {
  const on = {};
  const store = new Map();
  const caches = {
    open: async () => ({ add: async url => { store.set(url, new Response("offline page")); } }),
    match: async url => store.get(url),
    keys: async () => ["heyranks-old"],
    delete: async () => true,
  };
  const self = {
    location: new URL("https://www.heyranks.com/sw.js"),
    addEventListener: (type, fn) => { on[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const fetch = async () => { if (!online) throw new TypeError("Failed to fetch"); return new Response("network page"); };
  vm.runInNewContext(readFileSync("sw.js", "utf8"), { self, caches, fetch, URL, Response });
  return on;
}

async function request(on, url, { method = "GET", mode = "navigate" } = {}) {
  let pending = null;
  on.fetch({ request: { url, method, mode }, preloadResponse: Promise.resolve(undefined), respondWith: p => { pending = p; } });
  return pending ? (await pending).text() : null;
}

async function installed(online) {
  const on = loadWorker({ online });
  let done;
  on.install({ waitUntil: p => { done = p; } });
  await done;
  return on;
}

test("service worker: pages come from the network, and the offline page only when there's no connection", async () => {
  assert.equal(await request(await installed(true), "https://www.heyranks.com/dashboard"), "network page");
  assert.equal(await request(await installed(false), "https://www.heyranks.com/dashboard"), "offline page");
});

test("service worker leaves the API, other sites, form posts and files alone", async () => {
  const on = await installed(false);
  assert.equal(await request(on, "https://www.heyranks.com/api/me"), null);
  assert.equal(await request(on, "https://sdk.cashfree.com/js/v3/cashfree.js"), null);
  assert.equal(await request(on, "https://www.heyranks.com/login", { method: "POST" }), null);
  assert.equal(await request(on, "https://www.heyranks.com/assets/app.js", { mode: "no-cors" }), null);
});
