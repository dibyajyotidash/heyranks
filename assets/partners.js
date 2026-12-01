/* The proposal form on /white-label and /business: sends POST /api/partners and shows a thank-you. */
(() => {
  const form = document.getElementById("req");
  if (!form) return;
  const msg = document.getElementById("req-msg"), btn = form.querySelector("button[type=submit]");
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const data = new FormData(form);
    const body = { kind: form.dataset.kind, needs: data.getAll("needs") };
    for (const [k, v] of data.entries()) if (k !== "needs") body[k] = String(v).trim();
    btn.disabled = true;
    msg.className = "form-msg";
    msg.textContent = "Sending…";
    try {
      const r = await fetch("/api/partners", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(d?.error || "That didn't go through. Please try again, or email hello@dexosoftsolutions.com.");
      const done = document.getElementById("req-done");
      form.hidden = true;
      done.hidden = false;
      done.focus();
      try { window.hrEvent && window.hrEvent("generate_lead", { method: form.dataset.kind }); } catch {}
    } catch (err) {
      msg.className = "form-msg err";
      msg.textContent = err.message;
      btn.disabled = false;
    }
  });
})();
