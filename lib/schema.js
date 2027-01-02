/**
 * HeyRanks database schema and migrations. This file is the single source of truth.
 * Works on Cloudflare D1 and Turso/libSQL (both SQLite) through the D1-style API.
 *
 * Tables
 *   users          one row per account (login, profile, plan)
 *   sessions       logged-in browsers. id = SHA-256 of the cookie token, so a DB leak can't hijack sessions
 *   auth_tokens    single-use magic-link and password-reset tokens (hashed the same way)
 *   sites          websites a user tracks (Free/180-day: 1, Lifetime: 3)
 *   scans          every raw scan result: signup, weekly, manual rescan
 *   reports        roll-ups of scans per period: weekly, monthly, quarterly, half_yearly, yearly.
 *                  Upserted after every scan, so the current period is always live.
 *   payments       every verified payment (webhook or manual entry by an admin), source of revenue stats
 *   rate_limits    fixed-window counters for login/scan abuse protection and unique-visit counting
 *   page_views     daily visit counts per public page (no IPs or personal data stored)
 *   free_scans     anonymous homepage scans (interest tracking, AI recommendation check cache)
 *   uptime_checks  daily "is the site up?" result per paying site
 *   partner_requests  white-label / business proposal requests from the public pages
 *   leads          emails that get the short follow-up series (free check by email, free signups)
 *   meta           schema_version
 *
 *   users 1─* sites 1─* scans
 *                  1─* reports
 *   users 1─* sessions, auth_tokens, payments
 *
 * Dates are ISO-8601 UTC strings ("2026-11-23T06:00:00.000Z"); period bounds are "YYYY-MM-DD"
 * (start inclusive, end exclusive), so plain string comparison works for range queries.
 *
 * Migrations run automatically on the first request of each server instance (see ensureSchema).
 * To change the schema later: append a new function to MIGRATIONS. Never change what an old one does.
 * Every migration must be safe to run twice (CREATE ... IF NOT EXISTS, addColumn), because an instance
 * can die between a migration and the schema_version update.
 */

const TABLES = [
  `CREATE TABLE IF NOT EXISTS users (
    id                TEXT PRIMARY KEY,
    email             TEXT NOT NULL UNIQUE,
    name              TEXT,
    company           TEXT,
    whatsapp          TEXT,
    password_hash     TEXT,                              -- pbkdf2$iter$salt$hash, NULL = magic-link only
    role              TEXT NOT NULL DEFAULT 'user',      -- 'user' | 'admin' | 'ceo' (one at most)
    status            TEXT NOT NULL DEFAULT 'active',    -- 'active' | 'disabled'
    plan              TEXT NOT NULL DEFAULT 'free',      -- 'free' | '180day' | 'lifetime'
    plan_expires_at   TEXT,                              -- NULL for free and lifetime
    email_verified_at TEXT,                              -- set when the user proves the email (magic link / reset)
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    last_login_at     TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    ip           TEXT,
    user_agent   TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS auth_tokens (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose     TEXT NOT NULL,                           -- 'magic' | 'reset'
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    used_at     TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sites (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    hostname        TEXT NOT NULL,
    keywords        TEXT NOT NULL DEFAULT '[]',          -- JSON array, max 5
    status          TEXT NOT NULL DEFAULT 'active',      -- 'active' | 'paused'
    created_at      TEXT NOT NULL,
    last_scan_at    TEXT,
    last_weekly_at  TEXT,                                -- weekly job idempotency marker
    UNIQUE (user_id, hostname)
  )`,
  `CREATE TABLE IF NOT EXISTS scans (
    id            TEXT PRIMARY KEY,
    site_id       TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL,                         -- 'first' | 'weekly' | 'manual' | 'legacy' | 'demo'
    score         INTEGER NOT NULL,
    speed         INTEGER,
    checks_count  INTEGER NOT NULL DEFAULT 0,
    issues_count  INTEGER NOT NULL DEFAULT 0,
    passed        TEXT NOT NULL DEFAULT '[]',            -- JSON array of labels
    issues        TEXT NOT NULL DEFAULT '[]',            -- JSON array of {id,label,w,fix}
    created_at    TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reports (
    id               TEXT PRIMARY KEY,
    site_id          TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_type      TEXT NOT NULL,                      -- 'weekly' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly'
    period_start     TEXT NOT NULL,                      -- YYYY-MM-DD inclusive
    period_end       TEXT NOT NULL,                      -- YYYY-MM-DD exclusive
    scans_count      INTEGER NOT NULL,
    score_start      INTEGER NOT NULL,                   -- last score before the period (or first in it)
    score_end        INTEGER NOT NULL,
    score_avg        INTEGER NOT NULL,
    score_min        INTEGER NOT NULL,
    score_max        INTEGER NOT NULL,
    speed_avg        INTEGER,
    issues_resolved  INTEGER NOT NULL DEFAULT 0,
    issues_new       INTEGER NOT NULL DEFAULT 0,
    issues_open      INTEGER NOT NULL DEFAULT 0,
    summary          TEXT NOT NULL DEFAULT '{}',         -- JSON: trend, resolved, new, open, persistent
    emailed_at       TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    UNIQUE (site_id, period_type, period_start)
  )`,
  `CREATE TABLE IF NOT EXISTS payments (
    id            TEXT PRIMARY KEY,
    user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
    email         TEXT NOT NULL,
    provider      TEXT NOT NULL,                         -- 'cashfree' | 'dodo' | 'stripe' | 'razorpay' | 'lemonsqueezy' | 'manual'
    provider_ref  TEXT NOT NULL,
    plan          TEXT NOT NULL,
    amount        INTEGER NOT NULL DEFAULT 0,            -- minor units (cents / paise)
    currency      TEXT NOT NULL DEFAULT 'USD',
    status        TEXT NOT NULL DEFAULT 'paid',          -- 'paid' | 'refunded'
    applied_at    TEXT,                                  -- when the plan was granted to a user
    created_at    TEXT NOT NULL,
    UNIQUE (provider, provider_ref)
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key       TEXT PRIMARY KEY,
    count     INTEGER NOT NULL,
    reset_at  TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS page_views (
    day       TEXT NOT NULL,                             -- YYYY-MM-DD
    path      TEXT NOT NULL,
    views     INTEGER NOT NULL DEFAULT 0,
    visitors  INTEGER NOT NULL DEFAULT 0,                -- unique per IP per day (IP never stored here)
    PRIMARY KEY (day, path)
  )`,
];

const INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_users_created     ON users(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user     ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires  ON sessions(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_tokens_expires    ON auth_tokens(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sites_user        ON sites(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_scans_site_time   ON scans(site_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_scans_time        ON scans(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_reports_site      ON reports(site_id, period_type, period_start)`,
  `CREATE INDEX IF NOT EXISTS idx_reports_unsent    ON reports(period_type, emailed_at, period_end)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_email    ON payments(email)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_time     ON payments(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at)`,
];

async function tableExists(db, name) {
  return !!(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(name).first());
}

async function runAll(db, statements) {
  for (const sql of statements) await db.prepare(sql).run();
}

const hasColumn = async (db, table, column) => (await db.prepare(`PRAGMA table_info(${table})`).all()).results.some(c => c.name === column);

/**
 * ALTER TABLE ... ADD COLUMN that is safe to repeat: skipped when the column exists, and a "duplicate
 * column" error from another instance migrating at the same moment is ignored. Every migration uses it,
 * so a migration interrupted halfway can simply run again.
 */
async function addColumn(db, table, column, type) {
  if (await hasColumn(db, table, column)) return;
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch (err) {
    if (!(await hasColumn(db, table, column))) throw err;
  }
}

const MIGRATIONS = [
  // v1: accounts + period reports. Moves the pre-accounts tables (customers, reports) aside and copies their data.
  async db => {
    const legacy = await tableExists(db, "customers");
    if (legacy) {
      // Old "reports" had one row per customer-week; the new "reports" table has a different shape.
      if (await tableExists(db, "reports")) await db.prepare("ALTER TABLE reports RENAME TO legacy_reports").run();
      await db.prepare("ALTER TABLE customers RENAME TO legacy_customers").run();
    }
    await runAll(db, TABLES);
    await runAll(db, INDEXES);
    if (!legacy) return;

    const now = new Date().toISOString();
    await db.prepare(`
      INSERT OR IGNORE INTO users (id, email, whatsapp, plan, plan_expires_at, created_at, updated_at)
      SELECT id, email, whatsapp,
             CASE WHEN status = 'active' THEN plan ELSE 'free' END,
             CASE WHEN status = 'active' THEN expires_at ELSE NULL END,
             created_at, ?
      FROM legacy_customers`).bind(now).run();
    await db.prepare(`
      INSERT OR IGNORE INTO sites (id, user_id, hostname, keywords, created_at, last_scan_at, last_weekly_at)
      SELECT id, id, website, keywords, created_at, last_report_at, last_report_at FROM legacy_customers`).run();
    if (await tableExists(db, "legacy_reports")) {
      await db.prepare(`
        INSERT OR IGNORE INTO scans (id, site_id, user_id, kind, score, speed, checks_count, issues_count, passed, issues, created_at)
        SELECT id, customer_id, customer_id, 'legacy', score, speed,
               json_array_length(passed) + json_array_length(issues), json_array_length(issues),
               passed, issues, created_at
        FROM legacy_reports`).run();
    }
    // Period reports for the copied scans are rebuilt by ensureSchema's caller (needs lib/reports.js).
    return { rebuildAll: true };
  },

  // v2: Cashfree checkout. A Cashfree order is a payments row from the moment it's created:
  //   status 'pending' (order open) -> 'paid' (Cashfree's API says PAID) | 'failed' (expired)
  //   -> 'refunded' (refund webhook). Only 'paid' rows count anywhere (revenue, plans).
  //   session_id = Cashfree payment_session_id, reused if the user clicks "Pay" again.
  async db => {
    await addColumn(db, "payments", "session_id", "TEXT");
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, status)").run();
  },

  // v3: visitor analytics, one row per public page view (admin → Visitors). Modelled on
  // market_forecast_web's visitor_analytics, but privacy-first: no IP address is stored (visitor is a
  // hash of IP + browser that changes every day), location comes from the host's geo headers, and
  // referrers are kept as host names only. Rows older than ~13 months are deleted by the daily job.
  async db => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS visits (
      id            INTEGER PRIMARY KEY,
      at            TEXT NOT NULL,                       -- ISO time (UTC)
      day           TEXT NOT NULL,                       -- YYYY-MM-DD (UTC)
      session_id    TEXT,                                -- random per browser tab (sessionStorage), not a cookie
      visitor       TEXT NOT NULL,                       -- daily-rotating hash; the IP itself is never stored
      path          TEXT NOT NULL,
      referrer      TEXT,                                -- referring host only, NULL for direct / internal
      utm_source    TEXT, utm_medium TEXT, utm_campaign TEXT,
      country       TEXT,                                -- ISO code, e.g. IN
      region        TEXT,
      city          TEXT,
      device        TEXT, browser TEXT, os TEXT,
      screen_width  INTEGER,
      language      TEXT,
      timezone      TEXT,
      user_id       TEXT                                 -- set when the visitor is logged in
    )`).run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_visits_day ON visits(day)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_visits_at ON visits(at)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_visits_session ON visits(session_id)").run();
  },

  // v4: richer scan data — security headers, email auth records, RDAP domain info, AI summary.
  //   Nullable: older scans and the public free scan store NULL here.
  async db => {
    await addColumn(db, "scans", "details", "TEXT");
  },

  // v5: full-site audits (lib/audit.js).
  //   audits          one row per audit job; stage/state make it resumable; modules = provider data snapshots
  //   audit_pages     crawl queue + crawled pages (state queued | done | alias); data = extracted page JSON
  //   findings        problems found by an audit (evidence only; fix text comes from lib/catalog.js)
  //   finding_status  the owner's progress per finding fingerprint, kept across audits (open | done | ignored)
  //   competitors     competitor domains the owner tracks per site
  //   usage_events    every paid external call (AI, keyword/backlink data) with its cost, for limits and reporting
  //   sites.brand / market / ai_questions: report settings
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS audits (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,                 -- 'premium' (owner-started) | 'weekly'
        status TEXT NOT NULL,               -- queued | running | complete | failed | cancelled
        stage TEXT,                         -- collect | crawl | links | modules | analyze | complete
        page_limit INTEGER NOT NULL,
        pages_crawled INTEGER NOT NULL DEFAULT 0,
        pages_queued INTEGER NOT NULL DEFAULT 0,
        score INTEGER, coverage INTEGER,
        scores TEXT, summary TEXT, modules TEXT, state TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        error TEXT, lease_until TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_audits_site ON audits(site_id, created_at)",
      "CREATE INDEX IF NOT EXISTS idx_audits_status ON audits(status, lease_until)",
      "CREATE INDEX IF NOT EXISTS idx_audits_user ON audits(user_id, created_at)",
      `CREATE TABLE IF NOT EXISTS audit_pages (
        audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        state TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 50,
        found_from TEXT,
        status_code INTEGER, final_url TEXT, redirects INTEGER, data TEXT, fetched_at TEXT,
        PRIMARY KEY (audit_id, url)
      )`,
      "CREATE INDEX IF NOT EXISTS idx_audit_pages_queue ON audit_pages(audit_id, state, priority)",
      `CREATE TABLE IF NOT EXISTS findings (
        id TEXT PRIMARY KEY,
        audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
        site_id TEXT NOT NULL, user_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, check_id TEXT NOT NULL, category TEXT NOT NULL, severity TEXT NOT NULL,
        title TEXT NOT NULL, subject TEXT, data TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_findings_audit ON findings(audit_id)",
      "CREATE INDEX IF NOT EXISTS idx_findings_site ON findings(site_id, fingerprint)",
      `CREATE TABLE IF NOT EXISTS finding_status (
        site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,               -- open | done | ignored
        note TEXT, verified_at TEXT, verified_result TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (site_id, fingerprint)
      )`,
      `CREATE TABLE IF NOT EXISTS competitors (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        hostname TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL,
        UNIQUE (site_id, hostname)
      )`,
      `CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        user_id TEXT, site_id TEXT, audit_id TEXT,
        provider TEXT NOT NULL, operation TEXT NOT NULL,
        units INTEGER NOT NULL DEFAULT 1, cost_usd REAL NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_usage_time ON usage_events(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_events(user_id, created_at)",
      "CREATE INDEX IF NOT EXISTS idx_usage_audit ON usage_events(audit_id)",
    ]);
    for (const col of ["brand", "market", "ai_questions"]) await addColumn(db, "sites", col, "TEXT");
  },

  // v6: audits.lease_token. The worker holding an audit writes only while its token matches, so a worker
  //   that lost its lease (or whose audit was cancelled) can't overwrite anything.
  async db => {
    await addColumn(db, "audits", "lease_token", "TEXT");
  },

  // v7: free_scans. One row per anonymous homepage scan, so the admin can see who is interested (which
  //   websites were scanned, how they scored) and the funnel from visit -> free scan -> signup -> paid.
  //   context: the homepage facts the AI recommendation check needs (title, description, headings, text),
  //   kept so that check runs without fetching the site again. ai: that check's result (JSON), cached per site.
  //   No IP address or other visitor identifier is stored.
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS free_scans (
        id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        score INTEGER, issues INTEGER,
        context TEXT, ai TEXT, ai_mentioned INTEGER,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_free_scans_time ON free_scans(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_free_scans_host ON free_scans(hostname, created_at)",
    ]);
  },

  // v8: feedback. One-tap visitor surveys (same design as FutureGain's voice-of-customer): fixed answer keys
  //   so they can be counted, plus an optional comment. No visitor identifiers are stored.
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS feedback (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,               -- which question: 'objection'
        answer TEXT NOT NULL,               -- a fixed key from lib/api.js FEEDBACK_CHOICES
        comment TEXT,
        page TEXT,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_feedback_time ON feedback(source, created_at)",
    ]);
  },

  // v9: uptime_checks. The daily "is the site up?" check for paying customers' sites (lib/uptime.js), one row
  //   per site per day. up = the server answered below HTTP 500. Kept about 13 months.
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS uptime_checks (
        site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
        day TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
        up INTEGER NOT NULL,                -- 1 | 0
        status INTEGER,                     -- HTTP status, NULL when there was no answer
        ms INTEGER,                         -- response time of the request that decided it
        error TEXT,                         -- dns | tls | timeout | refused | http-5xx | ...
        checked_at TEXT NOT NULL,
        PRIMARY KEY (site_id, day)
      )`,
    ]);
  },

  // v10: uptime_checks.details. What the daily check saw while the site was up (JSON):
  //   { ms, schema: bool|null, bots_blocked: [bot names]|null, llms: bool|null }   null = couldn't tell.
  async db => {
    await addColumn(db, "uptime_checks", "details", "TEXT");
  },

  // v11: partner_requests. Proposal requests from the /white-label (agencies) and /business (many sites) pages.
  //   The details people typed, so we can reply and prepare a quote; deleted ~2 years after the last update.
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS partner_requests (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,                 -- 'white_label' | 'business'
        name TEXT NOT NULL, company TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL,
        website TEXT,
        sites TEXT NOT NULL,                -- how many client websites / locations: '1-5' | '6-20' | '21-50' | '51-200' | '200+'
        details TEXT NOT NULL DEFAULT '{}', -- JSON: { needs: [keys], industry, cities, role, notes }
        status TEXT NOT NULL DEFAULT 'new', -- new | contacted | proposal_sent | won | lost
        admin_note TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_partner_requests_time ON partner_requests(created_at)",
    ]);
  },

  // v12: users.google_sub. "Continue with Google": Google's permanent account id (the OpenID `sub`), so a
  //   Google login finds its account even if the Google email address changes. NULL for email-only accounts.
  async db => {
    await addColumn(db, "users", "google_sub", "TEXT");
    await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)").run();
  },

  // v13: visitor engagement (admin → Visitors → Visitor activity), so the admin can see what each visit was interested in.
  //   visits.pv          random id per page view (made in the browser), links engagement updates to the row
  //   visits.duration_s  seconds the page was actually on screen (tab visible), updated as the visitor reads
  //   visits.scroll_pct  how far down the page they scrolled, 0-100
  //   visit_events       what they did on the page: kind 'event' (a site event such as scan_completed or
  //                      begin_checkout), 'click' (a link or button, by its visible text), 'section' (a page
  //                      section they scrolled to) or 'faq' (a question they opened). Never anything typed into a
  //                      form. Same 13-month retention as visits.
  async db => {
    await addColumn(db, "visits", "pv", "TEXT");
    await addColumn(db, "visits", "duration_s", "INTEGER");
    await addColumn(db, "visits", "scroll_pct", "INTEGER");
    await runAll(db, [
      "CREATE INDEX IF NOT EXISTS idx_visits_pv ON visits(pv)",
      `CREATE TABLE IF NOT EXISTS visit_events (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        day TEXT NOT NULL,
        session_id TEXT,
        pv TEXT,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,                 -- event | click | section | faq
        label TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_visit_events_day ON visit_events(day)",
      "CREATE INDEX IF NOT EXISTS idx_visit_events_session ON visit_events(session_id, at)",
    ]);
  },

  // v14: visit_events by page view, for the per-page-view cap on stored activity.
  async db => {
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_visit_events_pv ON visit_events(pv)").run();
  },

  // v15: coupon codes. One row per code; uses is incremented atomically when an order is created with the code.
  //   discount_pct: percentage off the full price (1–100). max_uses: how many times the code can be used in total.
  //   payments.coupon_code: the code that was applied when the order was created (NULL if no coupon).
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS coupons (
        code        TEXT PRIMARY KEY,
        discount_pct INTEGER NOT NULL,
        max_uses    INTEGER NOT NULL DEFAULT 1,
        uses        INTEGER NOT NULL DEFAULT 0,
        expires_at  TEXT,
        plan        TEXT NOT NULL DEFAULT '180day',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_coupons_plan ON coupons(plan)",
    ]);
    await addColumn(db, "payments", "coupon_code", "TEXT");
  },

  // v16: follow-up emails (lib/followups.js).
  //   leads                 people who asked for their free check by email (source 'scan') or opened a free account
  //                         ('signup'). step = follow-ups already sent; next_at = when the next is due (NULL = finished
  //                         or stopped). id doubles as the unsubscribe key (a UUID, so it can't be guessed).
  //   free_scans.top_issues the free scan's top fixes (JSON [{label, fix, severity}]), for the emailed results
  //   users.checkout_reminder_at  when we last emailed about a checkout that wasn't paid (one reminder per 30 days)
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS leads (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL,               -- 'scan' | 'signup'
        hostname TEXT,
        scan_id TEXT,
        step INTEGER NOT NULL DEFAULT 0,
        next_at TEXT,
        unsubscribed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_leads_due ON leads(next_at)",
    ]);
    await addColumn(db, "free_scans", "top_issues", "TEXT");
    await addColumn(db, "users", "checkout_reminder_at", "TEXT");
  },

  // sites.gbp_place_id: the Google Places ID of the site's Business Profile (lib/gbp.js). Set by the owner in
  //   the report settings, or remembered after an audit finds a listing that links to the site's own domain.
  async db => {
    await addColumn(db, "sites", "gbp_place_id", "TEXT");
  },

  // users.whatsapp_weekly_at: when the user ticked "send me the weekly summary on WhatsApp". Numbers saved before
  //   this existed were saved with "we don't send WhatsApp messages", so they get nothing until the user opts in.
  async db => {
    await addColumn(db, "users", "whatsapp_weekly_at", "TEXT");
  },

  // featured_sites: websites whose owner asked, after a free scan, to be listed on the homepage as "recently
  //   audited". Nothing is shown until an admin approves it (status 'approved'). One row per website.
  async db => {
    await runAll(db, [
      `CREATE TABLE IF NOT EXISTS featured_sites (
        hostname TEXT PRIMARY KEY,
        scan_id TEXT,
        score INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        requested_at TEXT NOT NULL,
        decided_at TEXT
      )`,
      "CREATE INDEX IF NOT EXISTS idx_featured_status ON featured_sites(status, decided_at)",
    ]);
  },

  // featured_sites.icon: the site's own icon URL, found on its homepage ("" = none found, NULL = not looked yet).
  // Also lists the first four websites the owner of HeyRanks chose on 2026-12-13 (each can be removed in Admin).
  async db => {
    await addColumn(db, "featured_sites", "icon", "TEXT");
    const now = new Date().toISOString();
    for (const host of ["www.dexosoftsolutions.com", "www.checkmyplot.com", "www.futuregain.in", "pixoverstudios.com"]) {
      await db.prepare(`INSERT OR IGNORE INTO featured_sites (hostname, scan_id, score, status, requested_at, decided_at)
                        VALUES (?, NULL, NULL, 'approved', ?, ?)`).bind(host, now, now).run();
    }
  },

  // Removing a website keeps it (status 'removed', removed_at) so its history comes back if it's added again.
  // sites.added_paid = 1: a new website added on a paid plan in place of another (at most 2 per 30 days).
  async db => {
    await addColumn(db, "sites", "removed_at", "TEXT");
    await addColumn(db, "sites", "added_paid", "INTEGER");
  },

  // Google Search Console, connected by the site's owner: the encrypted refresh token, the matching property, and
  // the last 28 days of results cached for 12 hours.
  async db => {
    for (const c of ["gsc_token", "gsc_property", "gsc_connected_at", "gsc_data", "gsc_fetched_at"]) await addColumn(db, "sites", c, "TEXT");
  },

  // audits.note: one plain line on what a running audit is doing right now (for example waiting because the
  // site asked us to slow down), shown on the progress screen so the owner can see it's still working.
  async db => {
    await addColumn(db, "audits", "note", "TEXT");
  },

  // free_scans.report: what the scan found (JSON, see reportFindings), so its final report can be emailed or downloaded.
  async db => {
    await addColumn(db, "free_scans", "report", "TEXT");
  },

  // sites.weekly_lease: held while this week's report is being sent, so the daily job and a finishing audit never both send it.
  async db => {
    await addColumn(db, "sites", "weekly_lease", "TEXT");
  },
  // audits.error_detail: why an audit failed, for the admin (the customer sees audits.error).
  // users.is_test: the team's own or a test account, left out of the admin's numbers.
  // free_scans.contact_*: where the visitor asked to get the full report of that free check.
  async db => {
    await addColumn(db, "audits", "error_detail", "TEXT");
    await addColumn(db, "users", "is_test", "INTEGER NOT NULL DEFAULT 0");
    for (const c of ["contact_email", "contact_whatsapp", "contact_at"]) await addColumn(db, "free_scans", c, "TEXT");
  },
  // free_scans.user_id: the free account that ran it for its own website; unmetered: run by a paid, admin or test
  // account. Both are for the limits in lib/limits.js.
  async db => {
    await addColumn(db, "free_scans", "user_id", "TEXT");
    await addColumn(db, "free_scans", "unmetered", "INTEGER NOT NULL DEFAULT 0");
  },
  // signup_codes: the hash of the 6-digit code emailed to someone creating an account. The account itself (and the
  // password) is saved only once the code is typed in.
  async db => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS signup_codes (
      email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL)`).run();
  },
  // users.role 'ceo': at most one. admin_log: who changed what in /admin.
  async db => {
    await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_one_ceo ON users(role) WHERE role = 'ceo'").run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS admin_log (
      id TEXT PRIMARY KEY, at TEXT NOT NULL, admin_email TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT NOT NULL DEFAULT '')`).run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_admin_log_at ON admin_log(at)").run();
  },
  // users.admin_off: the CEO took this person off the team.
  async db => { await addColumn(db, "users", "admin_off", "INTEGER NOT NULL DEFAULT 0"); },
  // agency_brands: a white-label partner's name and logo (a JPEG data URL) for its PDF reports. An admin adds the row.
  async db => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS agency_brands (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, name TEXT, logo TEXT, updated_at TEXT NOT NULL)`).run();
  },
  // users.site_limit: how many websites an agency paid for (set by an admin). NULL: what the plan includes.
  async db => { await addColumn(db, "users", "site_limit", "INTEGER"); },
  // Partner referrals (lib/referrals.js). payments.ref_code: whose link brought the buyer; ref_pct: the partner's share when
  // the order was made; ref_paid_at: when that share was paid out.
  async db => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS referral_partners (
      code TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, pct INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`).run();
    await addColumn(db, "payments", "ref_code", "TEXT");
    await addColumn(db, "payments", "ref_pct", "INTEGER");
    await addColumn(db, "payments", "ref_paid_at", "TEXT");
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

let ready;

/**
 * Brings the database up to SCHEMA_VERSION. Cheap after the first call (one cached promise per instance).
 * onRebuild(db) is called when a migration imported legacy scans that need period reports.
 */
export function ensureSchema(db, onRebuild) {
  ready ??= migrate(db, onRebuild).catch(err => { ready = undefined; throw err; });
  return ready;
}

async function migrate(db, onRebuild) {
  await db.prepare("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  const row = await db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").first();
  let version = row ? Number(row.value) : 0;
  while (version < MIGRATIONS.length) {
    const result = await MIGRATIONS[version](db);
    version++;
    await db.prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?)
                      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(String(version)).run();
    if (result?.rebuildAll && onRebuild) await onRebuild(db);
  }
}
