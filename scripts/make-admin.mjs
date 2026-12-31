// Makes an existing HeyRanks account an admin, or with --ceo the CEO, directly in the database.
// Use it when emails can't be sent yet (RESEND_API_KEY not set), or when the CEO can't get in any more.
// Day to day, the CEO manages admins in Admin → Team.
// The account must exist first: sign up at /signup with that email.
//
//   Production (Turso): copy TURSO_DATABASE_URL and TURSO_AUTH_TOKEN from Vercel → heyranks → Settings →
//   Environment Variables into a file called .env.local (it's git-ignored), then:
//     node --env-file=.env.local scripts/make-admin.mjs you@example.com [--ceo]
//   Local dev database:
//     npm run make-admin -- you@example.com
import { mkdirSync } from "node:fs";

const ceo = process.argv.includes("--ceo"), role = ceo ? "ceo" : "admin";
const email = String(process.argv.slice(2).find(a => a !== "--ceo") || "").trim().toLowerCase();
if (!email.includes("@")) { console.error("Usage: node scripts/make-admin.mjs you@example.com [--ceo]"); process.exit(1); }
if (!process.env.TURSO_DATABASE_URL) {
  mkdirSync(".data", { recursive: true });
  process.env.TURSO_DATABASE_URL = "file:.data/dev.db";
}

const { d1 } = await import("../lib/db.js");
const { ensureSchema } = await import("../lib/schema.js");
const { rebuildAllReports } = await import("../lib/reports.js");
const db = d1(process.env);
await ensureSchema(db, rebuildAllReports);

const user = await db.prepare("SELECT id, role FROM users WHERE email = ?").bind(email).first();
if (!user) {
  console.error(`No account for ${email} in ${process.env.TURSO_DATABASE_URL.split("?")[0]}. Sign up at /signup first, then run this again.`);
  process.exit(1);
}
const now = new Date().toISOString();
if (user.role === "ceo" && !ceo) { console.error(`${email} is the CEO. Name another CEO first.`); process.exit(1); }
await db.batch([
  db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE role = 'ceo' AND id <> ? AND ? = 1").bind(now, user.id, ceo ? 1 : 0),
  db.prepare("UPDATE users SET role = ?, admin_off = 0, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?").bind(role, now, now, user.id),
]);
console.log(`${email} is now ${ceo ? "the CEO" : "an admin"}${user.role === role ? " (already was)" : ""}. Log in and open /admin.`);
