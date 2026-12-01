/* HeyRanks as a phone app (Android and iOS). Registers the service worker that makes the site installable,
   and on customer pages on a phone offers "Add to home screen" once: Android gets the browser's real install
   prompt; iPhone/iPad get the Share-menu steps, because Safari has no install prompt. */
(() => {
  if ("serviceWorker" in navigator) {
    addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }

  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const phone = matchMedia("(max-width: 767px)").matches;
  if (installed || !phone || !/^\/(dashboard|report)(\/|$)/.test(location.pathname)) return;

  const KEY = "hr_install_dismissed";
  try { if (Date.now() - Number(localStorage.getItem(KEY) || 0) < 30 * 864e5) return; } catch { return; }

  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const inAppBrowser = /FBAN|FBAV|Instagram|Line\/|; wv\)/.test(ua); // can't add to home screen from these
  const track = (name, params) => { try { window.hrEvent && window.hrEvent(name, params || {}); } catch {} };

  const css = `
.hri{position:fixed;left:12px;right:12px;bottom:80px;z-index:9998;display:flex;align-items:center;gap:8px;padding:8px 4px 8px 14px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;box-shadow:0 12px 32px rgba(15,23,32,.2);font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#0f1720}
.hri-t{flex:1;min-width:0}
.hri-h{display:block;font-size:14px}
.hri-t span{color:#475569}
.hri-t svg{vertical-align:-3px}
.hri-go{flex:none;min-height:44px;padding:0 18px;border:0;border-radius:999px;background:#0f1720;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.hri-x{flex:none;width:44px;height:44px;border:0;background:none;font-size:24px;line-height:1;color:#64748b;cursor:pointer}`;
  const SHARE_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>`;

  let bar = null;
  const hide = remember => {
    bar?.remove(); bar = null;
    if (remember) try { localStorage.setItem(KEY, String(Date.now())); } catch {}
  };
  // `how` is fixed markup from this file, never user input.
  function show(how, install) {
    if (bar) return;
    const style = document.createElement("style"); style.textContent = css; document.head.append(style);
    bar = document.createElement("div");
    bar.className = "hri"; bar.setAttribute("role", "region"); bar.setAttribute("aria-label", "Install the HeyRanks app");
    bar.innerHTML = `<div class="hri-t"><b class="hri-h">Get the HeyRanks app</b><span>${how}</span></div>`
      + (install ? `<button class="hri-go" type="button">Install</button>` : "")
      + `<button class="hri-x" type="button" aria-label="Not now">×</button>`;
    bar.querySelector(".hri-x").onclick = () => { hide(true); track("app_install_dismiss"); };
    if (install) bar.querySelector(".hri-go").onclick = install;
    document.body.append(bar);
    track("app_install_offer", { platform: install ? "android" : "ios" });
  }

  addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    setTimeout(() => show("Your reports, one tap from your home screen.", async () => {
      hide(true); // first, so the banner can't be left behind if the browser refuses the prompt
      try {
        e.prompt();
        const { outcome } = await e.userChoice;
        track("app_install_prompt", { outcome });
      } catch {}
    }), 2500);
  });
  if (ios && !inAppBrowser) setTimeout(() => show(`Tap <b>Share</b> ${SHARE_SVG} then <b>Add to Home Screen</b>.`), 2500);
})();
