/* HeyRanks visit counter for public pages (shown in Admin → Visitors). No cookies: the session id lives
   in sessionStorage and ends when the tab closes. The server stores no IP address.
   Engagement (Admin → Visitors → Visitor activity): time the page was on screen, how far it was scrolled,
   which page sections came into view, which links and buttons were clicked (by their visible text), which FAQ
   questions were opened, and the site's own events below. Nothing typed into a form is ever sent.
   Optional marketing tags: when GA4_MEASUREMENT_ID / META_PIXEL_ID are set in the environment,
   /api/config returns them and this file loads Google Analytics 4 and the Meta Pixel.
   window.hrEvent(name, params) sends a conversion event to whichever of them is loaded, and to the admin log. */
(() => {
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
  let sid = null;
  try {
    sid = sessionStorage.getItem("hr_sid");
    if (!sid) { sid = newId(); sessionStorage.setItem("hr_sid", sid); }
  } catch { /* private mode: count the visit without a session */ }
  const pv = newId(); // this page view; engagement updates refer to it
  const q = new URLSearchParams(location.search);
  let timezone = null;
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
  // sendBeacon survives the visitor clicking away straight after the page loads; fetch is the fallback.
  const beacon = body => {
    let sent = false;
    try { sent = !!(navigator.sendBeacon && navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }))); } catch {}
    if (!sent) fetch("/api/track", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body }).catch(() => {});
  };
  beacon(JSON.stringify({
    path: location.pathname, referrer: document.referrer, session_id: sid, pv,
    utm_source: q.get("utm_source"), utm_medium: q.get("utm_medium"), utm_campaign: q.get("utm_campaign"),
    screen_width: screen.width, language: navigator.language, timezone,
  }));

  // ─── engagement ──────────────────────────────────────────────────────────────
  const buf = [];
  let logged = 0;
  const log = (k, l) => {
    l = String(l ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!l || logged >= 150) return;
    logged++;
    buf.push({ k, l, t: Date.now() });
  };
  let visibleMs = 0, visibleSince = document.visibilityState === "visible" ? performance.now() : null;
  const activeSecs = () => Math.round((visibleMs + (visibleSince === null ? 0 : performance.now() - visibleSince)) / 1000);
  let maxScroll = 0;
  const onScroll = () => {
    const h = document.documentElement, room = h.scrollHeight - innerHeight;
    const p = room > 0 ? Math.round((scrollY / room) * 100) : 100;
    if (p > maxScroll) maxScroll = Math.min(100, p);
  };
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("load", onScroll);
  let lastSent = "";
  const flush = () => {
    const secs = activeSecs();
    const state = `${secs}|${maxScroll}`;
    if (!buf.length && state === lastSent) return;
    lastSent = state;
    const now = Date.now();
    do {
      beacon(JSON.stringify({
        type: "engage", path: location.pathname, pv, session_id: sid, duration_s: secs, scroll_pct: maxScroll,
        events: buf.splice(0, 40).map(e => ({ k: e.k, l: e.l, ago: Math.round((now - e.t) / 1000) })),
      }));
    } while (buf.length);
  };
  // Every 15 s for the first 2 minutes, then every minute, and none after 30 minutes (hiding or leaving the page
  // still sends a final update), so a tab left open on screen doesn't keep calling the server.
  let ticks = 0;
  setInterval(() => {
    ticks++;
    if (document.visibilityState === "visible" && (ticks <= 8 || (ticks <= 120 && ticks % 4 === 0))) flush();
  }, 15000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (visibleSince !== null) { visibleMs += performance.now() - visibleSince; visibleSince = null; }
      flush();
    } else visibleSince = performance.now();
  });
  addEventListener("pagehide", flush);

  // Clicks on links and buttons, by their visible text (and where a link goes). Chat and install-bar clicks are
  // left out: they're logged as site events instead.
  document.addEventListener("click", e => {
    const el = e.target.closest?.("a, button, [data-track]");
    if (!el || el.closest('[class*="hrs-"], [class*="hri"]')) return;
    let label = el.dataset.track || el.getAttribute("aria-label") || el.textContent || el.title || "";
    label = label.replace(/\s+/g, " ").trim().slice(0, 70);
    if (el.tagName === "A" && el.href) {
      try {
        const u = new URL(el.href, location.href);
        const dest = u.origin === location.origin ? u.pathname + u.hash : u.protocol.startsWith("http") ? u.hostname : u.protocol.replace(":", "");
        if (dest !== location.pathname) label += ` → ${dest}`;
      } catch {}
    }
    log("click", label || el.tagName.toLowerCase());
  }, true);
  // FAQ questions opened (<details>). "toggle" doesn't bubble, so listen in the capture phase.
  document.addEventListener("toggle", e => {
    const d = e.target;
    if (d.tagName === "DETAILS" && d.open) log("faq", d.querySelector("summary")?.textContent);
  }, true);
  // Page sections that came into view (once each): shows how far down the homepage people read.
  addEventListener("DOMContentLoaded", () => {
    if (!("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(entries => entries.forEach(en => {
      if (en.isIntersecting && (en.intersectionRatio >= 0.3 || en.intersectionRect.height >= innerHeight * 0.5)) {
        log("section", en.target.id);
        io.unobserve(en.target);
      }
    }), { threshold: [0, 0.15, 0.3, 0.6] });
    document.querySelectorAll("section[id]").forEach(s => io.observe(s));
  });

  // ─── site events → GA4, Meta Pixel and the admin log ────────────────────────
  const queue = [];
  const META_EVENTS = { sign_up: "CompleteRegistration", purchase: "Purchase", generate_lead: "Lead", begin_checkout: "InitiateCheckout" };
  // Event details worth keeping in the admin log (others, such as order ids, are left out).
  const LOG_KEYS = ["site", "score", "plan", "method", "source", "type", "answer", "mentioned", "q", "from", "outcome", "platform", "pages", "value"];
  // Free text (chat questions) and the website someone checked stay in our own log: Google and Meta don't get them.
  const PRIVATE_KEYS = ["q", "site"];
  let ready = false;
  let adsPurchase = null, adsFreeCheck = null; // where Google Ads counts a sale and a free check ("AW-…/label"), when its tag is loaded
  let ga4Only = {}; // with the Google Ads tag loaded: our own events go to Analytics only, Google Ads gets just the conversions below
  const send = (name, params = {}) => {
    const p = { ...params };
    PRIVATE_KEYS.forEach(k => delete p[k]);
    if (window.gtag) window.gtag("event", name, { ...p, ...ga4Only });
    // Only the order number (so a repeat isn't counted twice) and the amount.
    if (window.gtag && adsPurchase && name === "purchase") window.gtag("event", "conversion", { send_to: adsPurchase, transaction_id: p.transaction_id, value: p.value, currency: p.currency });
    // A finished free check, with nothing about the website or its result. Its health and AI parts finish separately; Google Ads counts one per ad click.
    if (window.gtag && adsFreeCheck && (name === "scan_completed" || name === "ai_check")) window.gtag("event", "conversion", { send_to: adsFreeCheck });
    if (window.fbq) META_EVENTS[name] ? window.fbq("track", META_EVENTS[name], p) : window.fbq("trackCustom", name, p);
  };
  // Page addresses for Google and Meta without query strings (one can carry the website someone typed, e.g. /signup?website=…),
  // except the campaign and ad-click tags attribution needs.
  const KEEP_PARAMS = /^(utm_[a-z]+|gclid|gbraid|wbraid|_gl|fbclid|plan)$/;
  const cleanUrl = u => {
    try {
      const x = new URL(u);
      [...x.searchParams.keys()].forEach(k => { if (!KEEP_PARAMS.test(k)) x.searchParams.delete(k); });
      x.hash = "";
      return x.href;
    } catch { return null; }
  };
  // The same for Meta, keeping the #place on the page and, on the payment page, the order number a refresh needs.
  const metaUrl = u => {
    const c = cleanUrl(u);
    if (!c) return null;
    const from = new URL(u), to = new URL(c), order = from.searchParams.get("order_id");
    if (order && from.origin === location.origin && from.pathname === "/payment") to.searchParams.set("order_id", order);
    if (from.origin === location.origin) to.hash = from.hash;
    return to.href;
  };
  window.hrEvent = (name, params) => {
    try {
      const p = params || {};
      log("event", [name, ...LOG_KEYS.filter(k => p[k] !== undefined && p[k] !== null && p[k] !== "").map(k => `${k}: ${p[k]}`)].join(" · "));
      if (["purchase", "sign_up", "begin_checkout", "generate_lead"].includes(name)) setTimeout(flush, 0); // often followed by a redirect
    } catch {}
    ready ? send(name, params) : queue.push([name, params]);
  };

  const add = src => { const s = document.createElement("script"); s.async = true; s.src = src; document.head.append(s); };
  // Google's and Meta's scripts are bigger than the page itself: start them at the first touch, scroll or key, or 4 seconds
  // after the page has loaded. Events wait in their queues until then. At once where people pay, so no sale is missed.
  const START = ["pointerdown", "touchstart", "keydown", "scroll", "mousemove"];
  const load = src => {
    if (/^\/(checkout|payment)/.test(location.pathname)) return add(src);
    let done = false;
    const go = () => { if (done) return; done = true; START.forEach(e => removeEventListener(e, go)); add(src); };
    START.forEach(e => addEventListener(e, go, { passive: true }));
    document.readyState === "complete" ? setTimeout(go, 4000) : addEventListener("load", () => setTimeout(go, 4000));
  };
  // Cache /api/config within the session so page 2+ skips the serverless round-trip.
  const getConfig = () => {
    if (window.hrPrice?.ready) return window.hrPrice.ready.then(c => c || {}); // assets/price.js already asked
    try { const v = sessionStorage.getItem("hr_cfg"); if (v) return Promise.resolve(JSON.parse(v)); } catch {}
    return fetch("/api/config").then(r => r.ok ? r.json() : null).then(c => {
      try { if (c) sessionStorage.setItem("hr_cfg", JSON.stringify(c)); } catch {}
      return c;
    });
  };
  getConfig().then(c => {
    const a = (c && c.analytics) || {};
    if (a.ga4 && /^G-[A-Z0-9]+$/.test(a.ga4)) {
      load(`https://www.googletagmanager.com/gtag/js?id=${a.ga4}`);
      window.dataLayer = window.dataLayer || [];
      window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag("js", new Date());
      const page = {};
      const loc = cleanUrl(location.href), ref = document.referrer && cleanUrl(document.referrer);
      if (loc) page.page_location = loc;
      if (ref) page.page_referrer = ref;
      window.gtag("set", page); // applies to the page view and every later event on this page
      window.gtag("config", a.ga4, page);
      const ads = a.google_ads;
      if (ads && /^AW-\d+$/.test(ads.id)) {
        window.gtag("config", ads.id, { ...page, allow_ad_personalization_signals: false }); // counts sales and free checks; no ads that follow people
        if (/^[\w-]+$/.test(ads.purchase || "")) adsPurchase = `${ads.id}/${ads.purchase}`;
        if (/^[\w-]+$/.test(ads.free_check || "")) adsFreeCheck = `${ads.id}/${ads.free_check}`;
        ga4Only = { send_to: a.ga4 };
      }
    }
    // Meta's script always sends the address in the address bar, so what KEEP_PARAMS leaves out is taken off it first (the pages
    // have read it by now). Never on the log-in and password pages: their addresses can hold a sign-in or reset link.
    if (a.meta_pixel && /^\d+$/.test(a.meta_pixel) && !/^\/(login|reset)/.test(location.pathname)) {
      const here = metaUrl(location.href);
      if (here && here !== location.href) history.replaceState(history.state, "", here);
      const from = document.referrer && metaUrl(document.referrer);
      if (from !== document.referrer) Object.defineProperty(document, "referrer", { value: from || "", configurable: true });
      const f = window.fbq = function () { f.callMethod ? f.callMethod.apply(f, arguments) : f.queue.push(arguments); };
      f.push = f; f.loaded = true; f.version = "2.0"; f.queue = []; f.disablePushState = true;
      load("https://connect.facebook.net/en_US/fbevents.js");
      window.fbq("init", a.meta_pixel);
      window.fbq("track", "PageView");
    }
  }).catch(() => {}).finally(() => { ready = true; queue.splice(0).forEach(([n, p]) => send(n, p)); });
})();
