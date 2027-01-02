/* Public pages are the same file for everyone, so their menu is built with "Log in". This asks the server who is
   logged in and, if someone is, shows their account there instead, linking to the dashboard. Visitors see no change.
   If the request fails, "Log in" stays, and /login takes someone who is already logged in to the dashboard. */
(() => {
  const links = [...document.querySelectorAll('a[href="/login"]')].map(a => ({ a, was: a.cloneNode(true) }));
  if (!links.length) return;

  function show(user) {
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
