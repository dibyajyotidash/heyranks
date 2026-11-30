/* HeyRanks visit counter for public pages (shown in Admin → Visitors). No cookies: the session id lives
   in sessionStorage and ends when the tab closes. The server stores no IP address.
   Optional marketing tags: when GA4_MEASUREMENT_ID / META_PIXEL_ID are set in the environment,
   /api/config returns them and this file loads Google Analytics 4 and the Meta Pixel.
   window.hrEvent(name, params) sends a conversion event to whichever of them is loaded. */
(() => {
  let sid = null;
  try {
    sid = sessionStorage.getItem("hr_sid");
    if (!sid) { sid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9]/g, "").slice(0, 24); sessionStorage.setItem("hr_sid", sid); }
  } catch { /* private mode: count the visit without a session */ }
  const q = new URLSearchParams(location.search);
  let timezone = null;
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
  const body = JSON.stringify({
    path: location.pathname, referrer: document.referrer, session_id: sid,
    utm_source: q.get("utm_source"), utm_medium: q.get("utm_medium"), utm_campaign: q.get("utm_campaign"),
    screen_width: screen.width, language: navigator.language, timezone,
  });
  // sendBeacon survives the visitor clicking away straight after the page loads; fetch is the fallback.
  let sent = false;
  try { sent = !!(navigator.sendBeacon && navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }))); } catch {}
  if (!sent) fetch("/api/track", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body }).catch(() => {});

  // Conversion events: queued until the tags load, then sent to GA4 and the Meta Pixel.
  const queue = [];
  const META_EVENTS = { sign_up: "CompleteRegistration", purchase: "Purchase", generate_lead: "Lead", begin_checkout: "InitiateCheckout" };
  let ready = false;
  const send = (name, params = {}) => {
    if (window.gtag) window.gtag("event", name, params);
    if (window.fbq) META_EVENTS[name] ? window.fbq("track", META_EVENTS[name], params) : window.fbq("trackCustom", name, params);
  };
  window.hrEvent = (name, params) => { ready ? send(name, params) : queue.push([name, params]); };

  const load = src => { const s = document.createElement("script"); s.async = true; s.src = src; document.head.append(s); };
  fetch("/api/config").then(r => (r.ok ? r.json() : null)).then(c => {
    const a = (c && c.analytics) || {};
    if (a.ga4 && /^G-[A-Z0-9]+$/.test(a.ga4)) {
      load(`https://www.googletagmanager.com/gtag/js?id=${a.ga4}`);
      window.dataLayer = window.dataLayer || [];
      window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag("js", new Date());
      window.gtag("config", a.ga4);
      if (a.google_ads && /^AW-\d+$/.test(a.google_ads)) window.gtag("config", a.google_ads);
    }
    if (a.meta_pixel && /^\d+$/.test(a.meta_pixel)) {
      const f = window.fbq = function () { f.callMethod ? f.callMethod.apply(f, arguments) : f.queue.push(arguments); };
      f.push = f; f.loaded = true; f.version = "2.0"; f.queue = [];
      load("https://connect.facebook.net/en_US/fbevents.js");
      window.fbq("init", a.meta_pixel);
      window.fbq("track", "PageView");
    }
  }).catch(() => {}).finally(() => { ready = true; queue.splice(0).forEach(([n, p]) => send(n, p)); });
})();
