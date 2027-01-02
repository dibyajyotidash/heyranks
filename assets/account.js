/* Public pages are the same file for everyone, so their menu is built with "Log in". This asks the server who is
   logged in and, if someone is, shows their account there instead, linking to the dashboard. Visitors see no change.
   If the request fails, "Log in" stays, and /login takes someone who is already logged in to the dashboard.
   Buy buttons are built to open /signup; for someone logged in they go straight to the payment page. */
(() => {
  // A partner's referral link (?ref=CODE): remembered for 60 days, for the order (HR.checkout in app.js). The last link wins.
  try {
    const ref = new URLSearchParams(location.search).get("ref");
    if (ref && /^[\w-]{3,40}$/.test(ref)) localStorage.setItem("hr_ref", JSON.stringify({ code: ref, until: Date.now() + 60 * 864e5 }));
  } catch {}
  const links = [...document.querySelectorAll('a[href="/login"]')].map(a => ({ a, was: a.cloneNode(true) }));
  let account = null;

  // Where a /signup link leads for someone who has an account: payment if a plan was picked, otherwise the dashboard.
  function past(href) {
    const u = new URL(href, location.href), to = new URLSearchParams(), plan = u.searchParams.get("plan"), site = u.searchParams.get("website");
    if (u.origin !== location.origin || u.pathname !== "/signup") return null;
    const buying = plan === "180day" || plan === "dfy";
    if (buying) to.set("plan", plan);
    if (site) to.set("website", site);
    return (buying ? "/checkout" : "/dashboard") + (to.size ? `?${to}` : "");
  }
  // At the click, not before: results and the chat add their own buttons later.
  for (const type of ["click", "auxclick"]) document.addEventListener(type, e => {
    const a = account && e.target.closest?.("a[href]"), to = a && past(a.href);
    if (to) a.href = to;
  }, true);

  function show(user) {
    account = user;
    // Remembered so /signup doesn't flash its form at someone it is about to send on. Says only that there is an account.
    try { user ? localStorage.setItem("hr_in", "1") : localStorage.removeItem("hr_in"); } catch {}
    for (const l of links) {
      const a = l.was.cloneNode(true);
      if (user) {
        const label = (user.name || "").trim() || user.email;
        a.href = "/dashboard";
        if (l.a.closest(".nav-links")) {
          a.classList.add("nav-account");
          a.title = `Logged in as ${user.email}`;
          a.setAttribute("aria-label", `${label}, go to your dashboard`);
          const dot = document.createElement("span"), name = document.createElement("span");
          dot.className = "acct-dot";
          dot.textContent = [...label][0].toUpperCase();
          name.className = "acct-name";
          name.textContent = label.split(/[\s@]/)[0];
          a.replaceChildren(dot, name);
        } else if (l.a.closest(".menu")) {
          a.classList.add("menu-account");
          a.textContent = `Your dashboard (${user.email})`;
        } else a.textContent = "Your dashboard";
      }
      l.a.replaceWith(a);
      l.a = a;
    }
  }

  const check = () => fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" })
    .then(r => (r.ok ? r.json() : null)).then(d => { if (d) show(d.user); }).catch(() => {});
  check();
  // Back button after logging in or out: the browser shows the page as it was, so ask again.
  addEventListener("pageshow", e => { if (e.persisted) check(); });
})();
