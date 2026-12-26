// A site whose homepage opens at both addresses while its other pages redirect from www to non-www: every page must
// be read once. (Each page used to be sent back to www, and only the homepage was read.) The audit also writes the
// customer questions when the owner hasn't entered any.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-auditwww-")), "a.db").replace(/\\/g, "/")}`;
createRequire(import.meta.url)("node:dns").promises.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
const { d1 } = await import("../lib/db.js");
const { ensureSchema } = await import("../lib/schema.js");
const { startAudit, advanceDueAudits } = await import("../lib/audit.js");

const LINKS = ["/about", "/pricing", "/services"];
const html = p => `<!doctype html><html lang="en"><head><title>Page ${p} of Sunny Tools</title></head><body><h1>${p}</h1><p>${`words about ${p} `.repeat(60)}</p>${LINKS.map(l => `<a href="${l}">${l}</a>`).join(" ")}</body></html>`;
const asked = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.hostname === "api.anthropic.com") {
    const b = JSON.parse(init.body), props = b.output_config?.format?.schema?.properties || {};
    if (props.questions) return Response.json({ model: b.model, stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 },
      content: [{ type: "text", text: JSON.stringify({ business_name: "Sunny Tools", questions: ["What is the best garden tool shop in Pune?", "Is Sunny Tools any good?", "Who repairs lawn mowers in Pune?"] }) }] });
    asked.push(b.messages[0].content);
    return Response.json({ type: "error", error: { type: "invalid_request_error", message: "no" } }, { status: 400 });
  }
  if (!/(^|\.)sunny-tools\.example$/.test(u.hostname)) return new Response("{}", { status: 404 });
  const known = u.pathname === "/" || LINKS.includes(u.pathname);
  if (!known) return new Response("Not found", { status: 404, headers: { "content-type": "text/html" } });
  if (u.hostname.startsWith("www.") && u.pathname !== "/") return new Response(null, { status: 308, headers: { location: `https://sunny-tools.example${u.pathname}` } });
  return new Response(html(u.pathname), { headers: { "content-type": "text/html" } });
};

test("pages that redirect from www to non-www are read, once each, and questions are written when there are none", async () => {
  const db = d1(process.env), now = new Date().toISOString();
  await ensureSchema(db, async () => {});
  await db.prepare("INSERT INTO users (id, email, plan, created_at, updated_at) VALUES ('u', 'x@example.com', 'lifetime', ?, ?)").bind(now, now).run();
  await db.prepare("INSERT INTO sites (id, user_id, hostname, created_at) VALUES ('s', 'u', 'www.sunny-tools.example', ?)").bind(now).run();
  await startAudit(db, { site: await db.prepare("SELECT * FROM sites").first(), kind: "premium", pageLimit: 50 });
  for (let i = 0; i < 5; i++) await advanceDueAudits(db, { DB: db, ANTHROPIC_API_KEY: "k" }, { budgetMs: 100_000 });
  const a = await db.prepare("SELECT status, pages_crawled, error FROM audits").first();
  assert.deepEqual([a.status, a.pages_crawled, a.error], ["complete", 4, null]);
  const { results } = await db.prepare("SELECT url FROM audit_pages WHERE state = 'done' ORDER BY url").all();
  assert.deepEqual(results.map(r => r.url), [...LINKS.map(l => `https://sunny-tools.example${l}`), "https://www.sunny-tools.example/"]);
  const site = await db.prepare("SELECT brand, ai_questions FROM sites").first();
  assert.deepEqual([site.brand, JSON.parse(site.ai_questions)], ["Sunny Tools", ["What is the best garden tool shop in Pune?", "Who repairs lawn mowers in Pune?"]], "a question with the business's own name is left out");
  assert.ok(asked.some(q => q.includes("best garden tool shop")), "and they're asked in the same audit");
});
