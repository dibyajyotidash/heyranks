// The contact form's checks, from the tester's sheet of 28 December 2026: what is refused, what must keep working,
// and that a message over the hourly limit is never reported as received.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-contact-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "contact.db").replace(/\\/g, "/")}`;
const { handleApi, CONTACT_TOPICS } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");

const env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "" };
const HOST = "heyranks.test";
const good = { kind: "contact", name: "Priya Das", email: "test.user+qa@example.co.in", topic: "My account", notes: "Please help me log in." };
let visitor = 0;
/** Sends the form; each call is a new visitor unless `ip` is given, so the hourly limit doesn't get in the way. */
async function send(fields, ip = `203.0.113.${++visitor}`) {
  const headers = { host: HOST, "content-type": "application/json", "x-real-ip": ip, "x-forwarded-for": ip };
  const req = new Request(`https://${HOST}/api/partners`, { method: "POST", headers, body: JSON.stringify({ ...good, ...fields }) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, "partners");
  return { status: res.status, data: await res.json() };
}
const saved = async () => (await env.DB.prepare("SELECT * FROM partner_requests").all()).results;

const REFUSED = {
  name: [["", /enter your name/], ["     ", /enter your name/], ["12345", /using letters/], ["@#$%", /using letters/], ["x".repeat(300), /shorten your name/]],
  email: ["", "abc", "abc@", "@mail.com", "a b@mail.com", "a@mail..com", "a@.mail.com", "a@mail.com."].map(v => [v, /valid email/]),
  phone: ["abcde", "123"].map(v => [v, /phone or WhatsApp/]),
  website: ["abc", "http://", "my site.com", "javascript:alert(1)"].map(v => [v, /website address/]),
  topic: [["", /what it's about/]],
  notes: [["", /short message/], [" \n ".repeat(20), /short message/], [".,".repeat(20), /in words/], ["a", /at least 10/], ["a".repeat(5001), /too long/], ["a".repeat(1501), /too long/]],
};
for (const [field, rows] of Object.entries(REFUSED)) for (const [value, message] of rows)
  test(`refuses ${field} ${JSON.stringify(value).slice(0, 30)}`, async () => {
    const r = await send({ [field]: value });
    assert.equal(r.status, 400);
    assert.match(r.data.error, message);
  });

test("nothing refused was saved", async () => assert.equal((await saved()).length, 0));

const ACCEPTED = {
  name: ["Priya Das", "R. K. D'Souza", "Anne-Marie", "ପ୍ରିୟା", "प्रिया", "x".repeat(100)],
  email: ["test.user+qa@example.co.in", "  Test@Example.COM "],
  phone: ["", "9876543210", "+91 98765 43210"],
  website: ["", "yourbusiness.com", "https://www.example.com"],
  topic: CONTACT_TOPICS,
  notes: ["ମୋର ଆକାଉଣ୍ଟ ଖୋଲୁନାହିଁ", "9876543210", "a".repeat(1500)],
};
for (const [field, values] of Object.entries(ACCEPTED)) for (const value of values)
  test(`accepts ${field} ${JSON.stringify(value).slice(0, 30)} and saves it whole`, async () => {
    assert.equal((await send({ [field]: value })).status, 201);
    const row = (await saved()).at(-1), details = JSON.parse(row.details);
    const got = { ...row, ...details }[field] ?? "";
    if (field === "website") assert.equal(got, value.replace("https://", ""));
    else assert.equal(got, field === "email" ? value.trim().toLowerCase() : value);
  });

test("the sixth message in an hour isn't saved, and the visitor is told it was not sent", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await send({}, "198.51.100.7")).status, 201);
  const before = (await saved()).length;
  const r = await send({}, "198.51.100.7");
  assert.equal(r.status, 429);
  assert.match(r.data.error, /not sent/);
  assert.doesNotMatch(r.data.error, /received|thanks/i);
  assert.equal((await saved()).length, before);
});
