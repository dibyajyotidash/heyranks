/* Opens and closes the phone menu (lib/menu.js). */
(() => {
  const btn = document.getElementById("menu-btn"), menu = document.getElementById("menu");
  if (!btn || !menu) return;
  const set = open => { menu.hidden = !open; btn.setAttribute("aria-expanded", String(open)); };
  btn.addEventListener("click", () => set(menu.hidden));
  menu.addEventListener("click", e => { if (e.target.closest("a")) set(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !menu.hidden) { set(false); btn.focus(); } });
  document.addEventListener("click", e => { if (!menu.hidden && !e.target.closest("nav")) set(false); });
})();
