/**
 * Who runs HeyRanks: one CEO and up to 10 admins.
 *   - The CEO (role 'ceo') can do everything an admin can. Only the CEO adds and removes admins, hands over the CEO
 *     role and reads the activity log.
 *   - An admin (role 'admin', or a confirmed ADMIN_EMAILS address) runs the rest of /admin.
 *   - Until there is a CEO, any admin can name one, once. No addresses here: this repository is public.
 * Nobody ever types a password for someone else: a new admin gets an emailed link to choose their own.
 */
import { HttpError, json, readJson, siteOrigin, isEmail } from "./http.js";
import { requireAdmin, isAdmin, isCeo, adminEmails, createAuthToken, verifyPassword, rateLimit } from "./auth.js";
import { sendEmail, simpleEmail, escHtml } from "./core.js";

export const MAX_ADMINS = 10;
const INVITE_DAYS = 3;
const LOG_ROWS = 100;
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const now = () => new Date().toISOString();

export const getCeo = db => db.prepare("SELECT id, email, name FROM users WHERE role = 'ceo'").first();

export async function logAdmin(db, admin, action, target = null, detail = "") {
  await db.prepare("INSERT INTO admin_log (id, at, admin_email, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), now(), admin.email, action, target, String(detail).slice(0, 300)).run();
}

async function requireCeo(db, request, env) {
  const user = await requireAdmin(db, request, env);
  if (!isCeo(user)) throw new HttpError(403, "Only the CEO can do this.");
  return user;
}

async function team({ request, db, env }) {
  const me = await requireAdmin(db, request, env), ceo = await getCeo(db);
  // Other admins see only whether a CEO still has to be named.
  if (!isCeo(me)) return json({ me: { email: me.email, is_ceo: false, has_password: !!me.password_hash }, has_ceo: !!ceo });
  const byEmail = adminEmails(env), marks = byEmail.map(() => "?").join(", ") || "''";
  const [{ results: rows }, { results: log }] = await Promise.all([
    db.prepare(`SELECT u.id, u.email, u.name, u.role, u.status, u.password_hash, u.google_sub, u.email_verified_at, u.last_login_at,
        (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS devices
      FROM users u WHERE u.role IN ('ceo', 'admin') OR u.email IN (${marks}) ORDER BY u.role = 'ceo' DESC, u.created_at`).bind(now(), ...byEmail).all(),
    db.prepare(`SELECT at, admin_email, action, target, detail FROM admin_log ORDER BY at DESC LIMIT ${LOG_ROWS}`).all(),
  ]);
  const members = rows.filter(u => isAdmin(u, env)).map(u => ({
    id: u.id, email: u.email, name: u.name, role: u.role === "ceo" ? "ceo" : "admin", status: u.status, devices: u.devices, last_login_at: u.last_login_at,
    from_settings: byEmail.includes(u.email), // stays an admin until the address is taken out of ADMIN_EMAILS
    invited: !u.email_verified_at || (!u.password_hash && !u.google_sub && !u.last_login_at),
  }));
  return json({ me: { email: me.email, is_ceo: true, has_password: !!me.password_hash }, has_ceo: true, max: MAX_ADMINS, members, log });
}

async function sendInvite({ request, db, env }, user) {
  const token = await createAuthToken(db, user.id, "reset", INVITE_DAYS * 24 * 60);
  const r = await sendEmail(user.email, "You're now a HeyRanks admin", simpleEmail("You're now a HeyRanks admin",
    `Hi${user.name ? ` ${escHtml(user.name)}` : ""}, you've been added to the HeyRanks team. Choose your own password to start. The link works once, for ${INVITE_DAYS} days. If it has expired, use “Forgot password?” on the login page. If you weren't expecting this, ignore this email.`,
    "Choose my password →", `${siteOrigin(request, env)}/reset?token=${encodeURIComponent(token)}`), env);
  return r.ok;
}

async function addAdmin(c) {
  const { request, db, env } = c, ceo = await requireCeo(db, request, env), body = await readJson(request);
  await rateLimit(db, `team-add:${ceo.id}`, 20, 3600);
  const email = clean(body.email, 254).toLowerCase(), name = clean(body.name, 80) || null;
  if (!isEmail(email)) throw new HttpError(400, "Please enter a valid email address.");
  let user = await db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  if (user && isAdmin(user, env)) throw new HttpError(409, "This person is already on the team.");
  if (user && user.role !== "user") throw new HttpError(400, "This account can't be an admin.");
  if (user && user.status !== "active") throw new HttpError(400, "This account is disabled. Re-enable it in the users list first.");
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first();
  if (n >= MAX_ADMINS) throw new HttpError(400, `The team is full: ${MAX_ADMINS} admins at most. Remove one first.`);

  const at = now(), proven = !!user?.email_verified_at;
  if (!user) {
    user = { id: crypto.randomUUID(), email, name };
    await db.prepare("INSERT INTO users (id, email, name, role, created_at, updated_at) VALUES (?, ?, ?, 'admin', ?, ?)").bind(user.id, email, name, at, at).run();
  } else if (!proven) {
    // Nobody has proved this address, so someone else may have opened the account: its password and logins stop working
    // before it becomes an admin. The owner of the inbox chooses a new password from the emailed link.
    await db.prepare("UPDATE users SET role = 'admin', password_hash = NULL, name = COALESCE(?, name), updated_at = ? WHERE id = ?").bind(name, at, user.id).run();
    await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
    await db.prepare("DELETE FROM auth_tokens WHERE user_id = ?").bind(user.id).run();
  } else await db.prepare("UPDATE users SET role = 'admin', name = COALESCE(name, ?), updated_at = ? WHERE id = ?").bind(name, at, user.id).run();
  await logAdmin(db, ceo, "Added admin", email);

  if (proven) return json({ ok: true, message: `${email} is now an admin. They log in as usual and open /admin.` });
  const sent = await sendInvite(c, user);
  return json({ ok: true, message: sent ? `${email} is now an admin. We emailed them a link to choose their own password.`
    : `${email} is now an admin, but the email couldn't be sent. They can use “Forgot password?” on the login page to choose a password.` });
}

async function changeAdmin(c) {
  const { request, db, env, params } = c, ceo = await requireCeo(db, request, env), body = await readJson(request);
  const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(params[0]).first();
  if (!user || !isAdmin(user, env)) throw new HttpError(404, "That admin no longer exists.");
  if (user.role === "ceo") throw new HttpError(400, "The CEO can't be changed here.");
  if (body.action === "invite") {
    if (user.email_verified_at) throw new HttpError(400, "They have already confirmed their email. They can log in, or use “Forgot password?”.");
    await rateLimit(db, `team-invite:${user.id}`, 5, 3600);
    if (!(await sendInvite(c, user))) throw new HttpError(502, "The email couldn't be sent just now. Please try again in a minute.");
    await logAdmin(db, ceo, "Sent the invitation again", user.email);
    return json({ ok: true, message: `We emailed ${user.email} a new link.` });
  }
  if (body.action !== "remove" && body.action !== "logout") throw new HttpError(400, "That isn't possible.");
  if (body.action === "remove") {
    if (adminEmails(env).includes(user.email)) throw new HttpError(400, "This admin is set in Vercel. Take the address out of ADMIN_EMAILS there, then redeploy.");
    await db.prepare("UPDATE users SET role = 'user', updated_at = ? WHERE id = ? AND role = 'admin'").bind(now(), user.id).run();
  }
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
  await logAdmin(db, ceo, body.action === "remove" ? "Removed admin" : "Logged admin out", user.email);
  return json({ ok: true, message: body.action === "remove" ? `${user.email} is no longer an admin. Their account is kept.` : `${user.email} was logged out everywhere.` });
}

/** Names the first CEO (any admin, once), or hands the role over (the CEO only; they stay on as an admin). */
async function setCeo({ request, db, env }) {
  const me = await requireAdmin(db, request, env), body = await readJson(request), ceo = await getCeo(db);
  if (ceo && ceo.id !== me.id) throw new HttpError(403, "Only the CEO can do this.");
  await rateLimit(db, `team-ceo:${me.id}`, 10, 3600);
  if (me.password_hash && !(await verifyPassword(body.password, me.password_hash))) throw new HttpError(400, "Your password is wrong.");
  const email = clean(body.email, 254).toLowerCase(), next = await db.prepare("SELECT * FROM users WHERE email = ? AND status = 'active'").bind(email).first();
  if (!next || !["user", "admin", "ceo"].includes(next.role)) throw new HttpError(404, "No active account has this email. Create the account on the sign-up page first.");
  if (next.role === "ceo") throw new HttpError(400, "This person is already the CEO.");
  if (!next.email_verified_at) throw new HttpError(400, "This account's email isn't confirmed yet. Use “Forgot password?” on the login page once to confirm it.");
  if (ceo && !isAdmin(next, env)) throw new HttpError(400, "Add this person as an admin first, then hand over.");
  // The unique index on the CEO role lets only one of two requests through.
  try {
    await db.batch([
      db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ? AND role = 'ceo'").bind(now(), ceo?.id ?? ""),
      db.prepare("UPDATE users SET role = 'ceo', updated_at = ? WHERE id = ?").bind(now(), next.id),
    ]);
  } catch { throw new HttpError(409, "The CEO was just changed. Please reload the page."); }
  await logAdmin(db, me, ceo ? "Handed over the CEO role" : "Named the first CEO", next.email);
  return json({ ok: true, message: `${next.email} is now the CEO.` });
}

export const TEAM_ROUTES = [
  ["GET",  /^admin\/team$/, team],
  ["POST", /^admin\/team$/, addAdmin],
  ["POST", /^admin\/team\/ceo$/, setCeo],
  ["POST", /^admin\/team\/([\w-]+)$/, changeAdmin],
];
