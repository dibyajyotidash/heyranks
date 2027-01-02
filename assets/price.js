/* The prices shown on the public pages, in one place. The server (/api/config) decides the currency (rupees in
   India, dollars elsewhere), the full price and whether the launch offer is on; this fills it in wherever a page says data-p:
     now    the price today
     day    the same price per day          alt    a note about the other currency or the offer
     free   zero in the right currency      dfy    "we do it for you"
     dfyalt, dfyin the rupee charge beside a dollar price: unlike the pass, "we do it for you" is always charged in rupees
     until  "$9 until …, then $30"          topbar " Until …, then $30."         offer  the offer line under the price
   If the request fails, the price the page was built with stays. Checkout always states the exact charge.
   window.hrPrice.ready resolves to the config (or null), for scripts that need it. */
(() => {
  const read = () => { try { return JSON.parse(sessionStorage.getItem("hr_cfg") || "null"); } catch { return null; } };
  const live = o => !!o && o.ends_at > new Date().toISOString();
  // A copy saved by an older page (in dollars for India, say), or while an offer that has since ended was on, would show an old
  // price: ask again.
  const usable = c => !!c?.display?.amount && !!c.price && !!c.ai_check && !!c.dfy_display && (!c.offer_display || !!c.offer_display.next_paise) && (c.country === "IN" ? c.display.currency === "INR" : "{{P180_CUR}}" === "INR" || c.display.currency === "USD") && (!c.offer_display || live(c.offer_display));
  const fmt = (minor, cur) => new Intl.NumberFormat(cur === "USD" ? "en-US" : "en-IN",
    { style: "currency", currency: cur, minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(minor / 100);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const P = window.hrPrice = { fmt, html: "{{P180_NOW}}", text: "{{P180_NOW}}", day: "{{P180_DAY}}", dfy: "{{P180_DFY}}",
    full: { currency: "{{P180_CUR}}", amount: Math.round(Number("{{P180_NUM}}") * 100) }, ready: null };

  function apply(root = document) {
    const c = P.config; if (!c) return;
    const cur = c.display.currency, full = c.display.amount, o = live(c.offer_display) ? c.offer_display : null;
    const now = o ? o.price_paise : full, inRupees = cur === "USD" && c.price.currency === "INR";
    const ends = o && new Date(o.ends_at).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
    P.full = { currency: cur, amount: full };
    P.text = fmt(now, cur);
    P.html = P.text;
    P.day = cur === "USD" ? `$${((Math.floor(now / 180) + 1) / 100).toFixed(2)}` : `₹${Math.ceil(now / 100 / 180)}`;
    P.dfy = fmt(c.dfy_display.amount, cur);
    const alt = [o && "launch price", inRupees && "charged in Indian rupees at checkout"].filter(Boolean).join(", ");
    const fill = { now: P.html, day: P.day, dfy: P.dfy, free: cur === "USD" ? "$0" : "₹0", alt: alt || "no auto-renewal",
      dfyalt: cur === "USD" ? " (charged as {{P180_DFY_INR}} in Indian rupees)" : "", dfyin: cur === "USD" ? "Charged as {{P180_DFY_INR}} in Indian rupees. " : "",
      until: o ? `launch price until ${ends}, then ${fmt(o.next_paise, cur)}` : "one payment", topbar: o ? ` Launch price until ${ends}, then ${fmt(o.next_paise, cur)}.` : "",
      offer: o ? `<span><b>Launch offer:</b> ${P.text} until ${ends}, then ${fmt(o.next_paise, cur)}. Applied automatically at checkout (code <b>${esc(o.code)}</b>).</span>` : "" };
    root.querySelectorAll("[data-p]").forEach(el => {
      const v = fill[el.dataset.p]; if (v === undefined) return;
      el.innerHTML = v; el.hidden = !v;
    });
    // The code goes along to signup and checkout, so nobody has to type it.
    if (o) try { if (!sessionStorage.getItem("hr_coupon")) sessionStorage.setItem("hr_coupon", o.code); } catch {}
  }

  const saved = read();
  P.ready = (usable(saved) ? Promise.resolve(saved) : fetch("/api/config").then(r => (r.ok ? r.json() : null)).then(c => {
    try { if (c) sessionStorage.setItem("hr_cfg", JSON.stringify(c)); } catch {}
    return c;
  })).then(c => { if (usable(c)) { P.config = c; apply(); } return c; }).catch(() => null);
})();
