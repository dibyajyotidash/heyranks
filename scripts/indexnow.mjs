// Tells Bing and the other IndexNow search engines about every URL in the live sitemap, so new and
// changed pages get crawled quickly. ChatGPT search and Microsoft Copilot draw on Bing's index.
// Run after a deploy that adds or changes public pages:  node scripts/indexnow.mjs
// The key file (<32 hex characters>.txt in the site root) proves we own the host. It isn't secret.
// The URLs come from the deployed sitemap, not the repo's sitemap.xml: scripts/build-static.mjs writes the real one
// to public/ at build time, and the copy in the repo root falls behind when pages are added.
import { readFileSync, readdirSync } from "node:fs";

const HOST = "www.heyranks.com";
const keyFile = readdirSync(".").find(f => /^[0-9a-f]{32}\.txt$/.test(f));
if (!keyFile) throw new Error("No IndexNow key file (32 hex characters + .txt) in the repo root");
const key = readFileSync(keyFile, "utf8").trim();
const keyLocation = `https://${HOST}/${keyFile}`;

// IndexNow rejects the submission unless the live site serves the key, so check that first.
// (Errors after a fetch set exitCode instead of throwing: throwing with a socket open crashes Node 25 on Windows.)
const live = await fetch(keyLocation).then(r => (r.ok ? r.text() : "")).catch(() => "");
const sitemap = await fetch(`https://${HOST}/sitemap.xml`, { cache: "no-store" }).then(r => (r.ok ? r.text() : "")).catch(() => "");
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
if (live.trim() !== key) {
  console.error(`${keyLocation} doesn't serve the key yet. Deploy first, then run this again. Nothing was sent.`);
  process.exitCode = 1;
} else if (!urlList.length || urlList.some(u => new URL(u).host !== HOST)) {
  console.error(`https://${HOST}/sitemap.xml must be reachable and list only ${HOST} URLs. Nothing was sent.`);
  process.exitCode = 1;
} else {
  const res = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key, keyLocation, urlList }),
  });
  // 200 = accepted, 202 = accepted while the key is being verified; anything else is a problem.
  console.log(`IndexNow answered ${res.status} ${res.statusText} for ${urlList.length} URLs`);
  if (res.status !== 200 && res.status !== 202) { console.log(await res.text()); process.exitCode = 1; }
}
