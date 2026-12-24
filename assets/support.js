/* HeyRanks support: a WhatsApp button and a rule-based help chat (same design as FutureGain's).
   No AI calls and no network requests: answers are written below, so they're instant, free and always
   correct. Desktop shows both round buttons; on phones only the chat button floats and the chat panel
   carries the WhatsApp link, so two buttons never cover the page. */
(() => {
  if (/^\/admin(\/|$)/.test(location.pathname)) return; // staff page: no support widgets

  const WA_NUMBER = "917325883395";
  const WA_URL = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent("Hi! I have a question about HeyRanks.")}`;
  const track = (name, params) => { try { window.hrEvent && window.hrEvent(name, params || {}); } catch {} };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // The price this visitor sees (assets/price.js), in place of the one the page was built with.
  const live = s => { const p = window.hrPrice; return p?.config ? String(s).replaceAll("{{P180_NOW}}", p.text).replaceAll("{{P180_DFY}}", p.dfy).replaceAll("{{P180_DAY}} a day", `${p.day} a day`) : s; };
  const L = (label, href) => ({ label, href });

  // ─── answers: first matching rule wins ────────────────────────────────────
  const RULES = [
    { k: /^(hi|hello|hey|hii|namaste|good (morning|afternoon|evening))\b/i, a: () => ({
      t: "Hi! 👋 I'm the HeyRanks guide. I can explain:\n• How the free AI check works\n• What the {{P180_NOW}} 180-Day Pass includes\n• Our money-back guarantee\n• How to get started\n\nWhat would you like to know?",
      l: [L("Run a free check", "/#scan"), L("Pricing", "/pricing")] }) },
    { k: /(do|make|fix|set ?up|install|handle).*\bfor me\b|done.?for.?(me|you)|(can|will|could) you (fix|make|install|set)|do you (make|fix|install|set)|4,?999/i, a: () => ({
      t: "Yes. **We do it for you, {{P180_DFY}} one-time**, with the 180-Day Pass included. We make the fixes on your website, set up your Google Business Profile and add your business to the main listing sites.\n\n**All live within 7 days of you giving us access, or a full refund.** We ask to be added as a manager and never need your password.",
      l: [L("Ask on WhatsApp", WA_URL), L("What's included", "/terms#done-for-you")] }) },
    { k: /guarantee.*(rank|top|first)|rank|top of|number one|#1|position/i, a: () => ({
      t: "Nobody can honestly guarantee what Google or an AI will show. What we guarantee is our fee: if HeyRanks isn't useful to you, ask within 14 days of paying and you get the full amount back.",
      l: [L("Refund terms", "/refund")] }) },
    { k: /refund|money.?back|guarantee|not.?happy|cancel|return/i, a: () => ({
      t: "**180-Day Pass, 14-day money-back guarantee:** if HeyRanks isn't useful to you, email us within 14 days of paying and we refund the full amount you paid. No reason needed.\n\n**We do it for you:** a full refund if the agreed work isn't live within 7 days of you giving us access.\n\nThere's nothing to cancel: it's a one-time payment that never renews.",
      l: [L("Full refund terms", "/refund")] }) },
    { k: /what.*(get|include)|feature|report|weekly|monday|fix(es)?\b|audit|dashboard/i, a: () => ({
      t: "With the **180-Day Pass** you get:\n• A website report every Monday (26 in total)\n• Up to 5 fixes a week, with code or text to paste\n• AI answers about you re-checked every month\n• A full-site audit of up to 50 pages\n• Score history and a progress dashboard\n• **14-day money-back guarantee**",
      l: [L("Start for {{P180_NOW}}", "/signup?plan=180day"), L("How it works", "/how-it-works#how")] }) },
    { k: /price|cost|how much|₹|rs\.?|rupee|fee|cheap|expensive|discount|offer|plan/i, a: () => ({
      t: "**180-Day Pass: {{P180_NOW}} one-time** (less than {{P180_DAY}} a day). You make the fixes with our step-by-step help.\n\n**We do it for you: {{P180_DFY}} one-time**, with the pass included.\n\nNo subscription and no auto-renewal.\n\nThe AI check on the homepage is **free**, with no signup.",
      l: [L("Start for {{P180_NOW}}", "/signup?plan=180day"), L("We do it for you", "/pricing#done-for-you")] }) },
    { k: /pay|upi|card|net.?bank|cashfree|invoice|gst|receipt/i, a: () => ({
      t: "You pay securely through **Cashfree**: UPI, debit or credit card, or net banking. Your plan switches on as soon as the payment goes through, and a receipt is emailed to you.",
      l: [L("Start for {{P180_NOW}}", "/signup?plan=180day")] }) },
    { k: /ai check|free check|how.*(work|check)|chatgpt|gemini|claude|perplexity|recommend|ai search|aeo|geo/i, a: () => ({
      t: "The free check reads your homepage to understand what you do and where, then asks Claude, an AI assistant, the question your customers ask (like \"best dental clinic in Bhubaneswar\"), **without showing it your website**. You see who it recommends and whether you're one of them.\n\nThe fixes we send help every assistant understand you: ChatGPT, Gemini, Claude and Perplexity.",
      l: [L("Run the free check", "/#scan")] }) },
    { k: /how long|when|results?|time|days|weeks|fast|quick/i, a: () => ({
      t: "Your first report arrives on the Monday after you sign up. Most fixes take minutes to apply. AI assistants update what they know over weeks, which is why the pass runs **180 days** and re-checks AI answers every month.",
      l: [L("Our guarantee", "/how-it-works#guarantee")] }) },
    { k: /technical|developer|code|coding|wordpress|shopify|wix|skill|don.?t know/i, a: () => ({
      t: "No technical skills needed. Every fix is explained in plain English with the exact code or text to paste. It works with WordPress, Shopify, Wix and custom sites. Got a developer? Just forward them the Monday email.",
      l: [L("Run a free check", "/#scan")] }) },
    { k: /agency|client|multiple|many sites|several|white.?label/i, a: () => ({
      t: "Agencies are welcome. Each account tracks one website and every report arrives by email, so you can forward it to your client. For several client sites, use one 180-Day Pass per site. For volume pricing, message us on WhatsApp.",
      l: [L("WhatsApp us", WA_URL)] }) },
    { k: /sign ?up|register|account|start|begin|get started|buy|purchase|subscribe/i, a: () => ({
      t: "Getting started takes about a minute:\n1. Run the **free check** to see where you stand\n2. Click **Start for {{P180_NOW}}** and create your account\n3. Pay with UPI, card or net banking\n4. Your first report arrives on Monday",
      l: [L("Start for {{P180_NOW}}", "/signup?plan=180day"), L("Free check first", "/#scan")] }) },
    { k: /log ?in|password|forgot|reset|sign ?in/i, a: () => ({
      t: "You can log in with your password, or ask for a one-time login link by email. Forgot your password? Reset it in a few seconds.",
      l: [L("Log in", "/login"), L("Reset password", "/reset")] }) },
    { k: /privacy|data|safe|secure|gdpr|store/i, a: () => ({
      t: "We only read your public website and DNS records. We never ask for your passwords, we don't store card details (Cashfree handles payments), and you can delete your account at any time.",
      l: [L("Privacy policy", "/privacy")] }) },
    { k: /who|company|team|founder|dexosoft|trust|real|legit|scam|contact|human|talk|call|phone|email|whatsapp|support/i, a: () => ({
      t: "HeyRanks is made by **DexoSoft Solutions**, a Udyam-registered software company in Bhubaneswar, the team that also runs FutureGain. You can talk to a real person:\n• WhatsApp: +91 73258 83395\n• Email: hello@dexosoftsolutions.com",
      l: [L("WhatsApp us", WA_URL), L("Contact page", "/contact")] }) },
  ];
  const FALLBACK = () => ({
    t: "I'm not sure about that one, but a real person can help on WhatsApp, usually within a few minutes during the day.\n\nOr try asking:\n• \"How does the free check work?\"\n• \"What do I get for {{P180_NOW}}?\"\n• \"How does the refund work?\"",
    l: [L("WhatsApp us", WA_URL), L("Run a free check", "/#scan")] });
  const answer = q => (RULES.find(r => r.k.test(q)) || { a: FALLBACK }).a(q);
  const PROMPTS = ["How does the free check work?", "What do I get for {{P180_NOW}}?", "How does the refund work?", "Talk to a human"];

  // ─── styles ───────────────────────────────────────────────────────────────
  const css = `
.hrs-fab{position:fixed;right:16px;z-index:9999;width:52px;height:52px;border-radius:50%;border:0;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 6px 22px rgba(15,23,32,.28);transition:transform .2s}
.hrs-fab:hover{transform:scale(1.08)}
.hrs-away .hrs-fab,.hrs-away .hrs-tip{visibility:hidden;opacity:0;pointer-events:none}
.hrs-chat-btn{bottom:calc(16px + env(safe-area-inset-bottom, 0px));background:#0f1720;color:#fff}
.hrs-wa-btn{bottom:80px;background:#25D366}
.hrs-tip{position:fixed;right:16px;bottom:142px;z-index:9999;max-width:240px;background:#fff;border:1px solid rgba(37,211,102,.45);border-radius:16px 16px 4px 16px;padding:10px 14px;box-shadow:0 10px 30px rgba(0,0,0,.15);font:13px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#0f1720}
/* theme.css makes every <b> white, which hid this heading on the white bubble */
.hrs-tip b{display:block;font-size:13px;color:#0f1720!important}
.hrs-tip span{color:#475569;font-size:12px}
.hrs-tip button{position:absolute;top:-10px;right:-10px;width:24px;height:24px;border-radius:50%;border:0;background:#e2e8f0;cursor:pointer;font-size:14px;line-height:1}
.hrs-panel{position:fixed;right:16px;bottom:80px;z-index:10000;width:min(360px,calc(100vw - 32px));max-height:min(540px,calc(100vh - 110px));max-height:min(540px,calc(100dvh - 110px));display:flex;flex-direction:column;background:#fff;border:1px solid #e2e8f0;border-radius:18px;box-shadow:0 24px 60px rgba(15,23,32,.25);overflow:hidden;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#0f1720}
.hrs-panel[hidden]{display:none}
.hrs-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;background:#0f1720;color:#fff}
.hrs-head b{font-size:14px}.hrs-online{font-size:11px;color:#86efac}
.hrs-head a{color:#25D366;font-size:12px;font-weight:600;border:1px solid rgba(37,211,102,.5);border-radius:8px;padding:4px 8px;text-decoration:none}
.hrs-close{background:none;border:0;color:#cbd5e1;font-size:22px;cursor:pointer;line-height:1;width:44px;height:44px;margin:-10px -12px -10px -6px}
.hrs-body{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;min-height:min(240px,30vh);background:#f5f7fa}
.hrs-msg{max-width:86%;padding:9px 12px;border-radius:14px;white-space:pre-line;font-size:13px}
.hrs-q{align-self:flex-end;background:#0f1720;color:#fff;border-bottom-right-radius:4px}
.hrs-a{align-self:flex-start;background:#fff;border:1px solid #e2e8f0;border-bottom-left-radius:4px}
.hrs-links{display:flex;flex-wrap:wrap;gap:6px;margin-top:-4px}
.hrs-links a{font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:#e6f1f9;color:#0b3b5c;text-decoration:none}
.hrs-chips{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}
.hrs-chips button{font:inherit;font-size:12px;padding:5px 10px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;cursor:pointer}
.hrs-chips button:hover{border-color:#0f1720}
.hrs-intro{text-align:center;color:#475569;font-size:13px;padding:8px 4px}
.hrs-typing{align-self:flex-start;color:#94a3b8;font-size:13px}
.hrs-input{display:flex;gap:8px;padding:10px;border-top:1px solid #e2e8f0;background:#fff}
.hrs-input input{flex:1;font:inherit;font-size:13px;padding:9px 12px;border:1px solid #cbd5e1;border-radius:10px;outline:none}
.hrs-input input:focus{border-color:#0f1720}
.hrs-input button{border:0;border-radius:10px;background:#0f1720;color:#fff;padding:0 14px;font-weight:600;cursor:pointer}
@media(max-width:767px){.hrs-wa-btn,.hrs-tip{display:none}.hrs-panel{bottom:calc(76px + env(safe-area-inset-bottom, 0px))}
  /* 16px stops iPhone Safari zooming the page when the box is tapped; bigger tap targets for fingers */
  .hrs-input input{font-size:16px}.hrs-chips button{min-height:40px;padding:6px 12px}.hrs-links a{display:inline-flex;align-items:center;min-height:36px}
  .hrs-head a{min-height:36px;display:inline-flex;align-items:center}
  /* keep the last thing on the page clear of the chat button */
  body{padding-bottom:72px}}
/* phone turned sideways: use the full height beside the buttons */
@media(max-height:500px){.hrs-panel{bottom:8px;right:80px;max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);width:min(380px,calc(100vw - 96px))}.hrs-body{min-height:0}.hrs-tip{display:none}}
@media(min-width:768px){.hrs-head a.hrs-wa-mobile{display:none}}
@media(prefers-reduced-motion:reduce){.hrs-fab{transition:none}}
/* "Download PDF" prints the page: the WhatsApp button is a link, so the print rule that hides buttons missed it */
@media print{.hrs-fab,.hrs-tip,.hrs-panel{display:none!important}}`;
  const style = document.createElement("style"); style.textContent = css; document.head.append(style);

  const WA_SVG = `<svg viewBox="0 0 24 24" width="26" height="26" fill="#fff" aria-hidden="true"><path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.47-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.69.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z"/><path d="M12 0C5.37 0 0 5.37 0 12c0 2.12.55 4.12 1.53 5.85L.06 23.62a.75.75 0 00.92.92l5.77-1.47A11.94 11.94 0 0012 24c6.63 0 12-5.37 12-12S18.63 0 12 0zm0 21.75c-1.8 0-3.48-.49-4.93-1.35l-.35-.21-3.67.93.95-3.57-.23-.37A9.69 9.69 0 012.25 12C2.25 6.62 6.62 2.25 12 2.25S21.75 6.62 21.75 12 17.38 21.75 12 21.75z"/></svg>`;
  const CHAT_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;

  // ─── WhatsApp button + one-time tip (desktop) ─────────────────────────────
  const wa = document.createElement("a");
  wa.className = "hrs-fab hrs-wa-btn"; wa.href = WA_URL; wa.target = "_blank"; wa.rel = "noopener noreferrer";
  wa.setAttribute("aria-label", "Chat with us on WhatsApp"); wa.innerHTML = WA_SVG;
  wa.addEventListener("click", () => { hideTip(); track("whatsapp_click", { from: "fab" }); });

  let tip = null;
  const tipSeen = () => { try { return sessionStorage.getItem("hr_wa_tip") === "1"; } catch { return true; } };
  function hideTip() { if (tip) { tip.remove(); tip = null; } try { sessionStorage.setItem("hr_wa_tip", "1"); } catch {} }
  if (!tipSeen() && !/^\/dashboard/.test(location.pathname)) {
    setTimeout(() => {
      if (tipSeen() || panel || document.documentElement.classList.contains("hrs-away")) return;
      tip = document.createElement("div"); tip.className = "hrs-tip"; tip.setAttribute("role", "status");
      tip.innerHTML = `<button aria-label="Dismiss">×</button><b>Questions before you start?</b><span>Chat with the founder on WhatsApp.</span>`;
      tip.querySelector("button").onclick = hideTip;
      document.body.append(tip);
      setTimeout(hideTip, 12000);
    }, 8000);
  }

  // ─── chat ─────────────────────────────────────────────────────────────────
  const btn = document.createElement("button");
  btn.className = "hrs-fab hrs-chat-btn"; btn.setAttribute("aria-label", "Open help chat"); btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = CHAT_SVG;

  let panel = null, body = null, busy = false;
  function addLinks(links) {
    if (!links?.length) return;
    const row = document.createElement("div"); row.className = "hrs-links";
    row.innerHTML = links.map(l => `<a href="${esc(l.href)}"${/^https?:/.test(l.href) ? ' target="_blank" rel="noopener noreferrer"' : ""}>${esc(live(l.label))}</a>`).join("");
    row.querySelectorAll("a").forEach(a => a.addEventListener("click", () => {
      if (a.href.includes("wa.me")) track("whatsapp_click", { from: "chat" });
      if (a.getAttribute("href").startsWith("/#")) close();
    }));
    body.append(row);
  }
  function bubble(text, cls) {
    const d = document.createElement("div"); d.className = `hrs-msg ${cls}`;
    d.innerHTML = esc(live(text)).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    body.append(d); return d;
  }
  function ask(q) {
    q = String(q || "").trim().slice(0, 300);
    if (!q || busy) return;
    body.querySelector(".hrs-intro")?.remove();
    bubble(q, "hrs-q");
    busy = true;
    const typing = document.createElement("div"); typing.className = "hrs-typing"; typing.textContent = "typing…"; body.append(typing);
    body.scrollTop = body.scrollHeight;
    track("chat_question", { q: q.slice(0, 80) });
    setTimeout(() => {
      typing.remove();
      const r = /talk to a human/i.test(q) ? RULES.at(-1).a(q) : answer(q);
      bubble(r.t, "hrs-a"); addLinks(r.l);
      busy = false; body.scrollTop = body.scrollHeight;
    }, 600);
  }
  let isOpen = false;
  function open() {
    if (isOpen) return;
    isOpen = true;
    hideTip();
    if (panel) { // reopening: show the same conversation again
      panel.hidden = false;
      btn.setAttribute("aria-expanded", "true"); btn.setAttribute("aria-label", "Close help chat"); btn.innerHTML = "×"; btn.style.fontSize = "26px";
      track("chat_open");
      return;
    }
    panel = document.createElement("div"); panel.className = "hrs-panel"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "HeyRanks help");
    panel.innerHTML = `
      <div class="hrs-head"><div><b>HeyRanks guide</b><div class="hrs-online">● Online · instant answers</div></div>
        <div style="display:flex;gap:8px;align-items:center"><a class="hrs-wa-mobile" href="${esc(WA_URL)}" target="_blank" rel="noopener noreferrer">WhatsApp us</a>
        <button class="hrs-close" aria-label="Close chat">×</button></div></div>
      <div class="hrs-body" aria-live="polite"><div class="hrs-intro">Ask about the free AI check, pricing or our guarantee.<br>Prefer a person? Tap WhatsApp.</div>
        <div class="hrs-chips">${PROMPTS.map(p => `<button type="button">${esc(live(p))}</button>`).join("")}</div></div>
      <form class="hrs-input"><input type="text" placeholder="Type your question…" aria-label="Your question" maxlength="300"><button type="submit">Send</button></form>`;
    body = panel.querySelector(".hrs-body");
    panel.querySelector(".hrs-close").onclick = close;
    panel.querySelector(".hrs-wa-mobile").onclick = () => track("whatsapp_click", { from: "chat_header" });
    panel.querySelectorAll(".hrs-chips button").forEach(b => b.onclick = () => { body.querySelector(".hrs-chips")?.remove(); ask(b.textContent); });
    const form = panel.querySelector("form"), input = form.querySelector("input");
    form.onsubmit = e => { e.preventDefault(); body.querySelector(".hrs-chips")?.remove(); ask(input.value); input.value = ""; };
    document.body.append(panel);
    btn.setAttribute("aria-expanded", "true"); btn.setAttribute("aria-label", "Close help chat"); btn.innerHTML = "×"; btn.style.fontSize = "26px";
    // Only focus on devices with a mouse: on phones it would pop the keyboard up over the answers.
    if (matchMedia("(pointer: fine)").matches) input.focus({ preventScroll: true });
    track("chat_open");
  }
  function close() {
    isOpen = false;
    if (panel) panel.hidden = true;
    btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-label", "Open help chat"); btn.innerHTML = CHAT_SVG; btn.style.fontSize = "";
  }
  btn.onclick = () => (isOpen ? close() : open());
  document.addEventListener("keydown", e => { if (e.key === "Escape" && isOpen) close(); });

  // On the home page the buttons sat on top of "Start free analysis" on phones. They stay away while the form is on screen,
  // and come back once the visitor scrolls past it or the result replaces it.
  const mount = () => {
    document.body.append(wa, btn);
    const form = document.getElementById("scan");
    if (!form || !window.IntersectionObserver) return;
    new IntersectionObserver(es => document.documentElement.classList.toggle("hrs-away", es.at(-1).isIntersecting && !isOpen)).observe(form);
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", mount) : mount();

  // For tests: the answer engine without the page.
  window.__hrSupportAnswer = answer;
  // The dashboard's "Ask a question" button opens this chat.
  window.hrOpenChat = open;
})();
