/* HeyRanks app helpers, shared by the login, dashboard and admin pages. No build step: exposes window.HR. */
(() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /** JSON fetch against /api. A 401 outside auth/* sends the user to the login page. */
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch("/api/" + path, {
      method, credentials: "same-origin",
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401 && !path.startsWith("auth/")) {
      location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
      throw new Error("Please log in.");
    }
    if (!res.ok) { const e = new Error(data?.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
    return data;
  }

  const fmt = n => (n === null || n === undefined ? "–" : Number(n).toLocaleString("en-US"));
  const compact = n => {
    const a = Math.abs(n);
    if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (a >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return fmt(Math.round(n));
  };
  const money = (minor, cur = "INR") => new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", {
    style: "currency", currency: cur, maximumFractionDigits: minor % 100 ? 2 : 0, minimumFractionDigits: minor % 100 ? 2 : 0,
  }).format((minor || 0) / 100);
  const date = (iso, o = { day: "numeric", month: "short", year: "numeric" }) =>
    iso ? new Date(iso.length === 10 ? iso + "T00:00:00Z" : iso).toLocaleDateString("en-GB", { timeZone: "UTC", ...o }) : "–";
  function ago(iso) {
    if (!iso) return "never";
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return date(iso);
  }
  const scoreClass = s => (s >= 75 ? "good" : s >= 45 ? "warn" : "bad");
  const scoreWord = s => (s >= 75 ? "Good" : s >= 45 ? "Needs work" : "Poor");
  const signed = n => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "±0");

  let toastTimer;
  function toast(msg) {
    let el = document.getElementById("toast");
    if (!el) { el = document.createElement("div"); el.id = "toast"; el.setAttribute("role", "status"); document.body.append(el); }
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  /**
   * Opens the checkout for a paid plan: Cashfree's, or Dodo's for dollar payments. Both send the buyer back to
   * /payment?order_id=..., which confirms the payment. Throws if checkout can't start.
   * couponCode is optional; pass null/undefined to skip. `agreed` is for "we do it for you" only.
   */
  async function checkout(plan, couponCode, agreed) {
    const body = { plan };
    if (agreed) body.agreed = true;
    if (couponCode) body.coupon_code = couponCode;
    try { const r = JSON.parse(localStorage.getItem("hr_ref") || "null"); if (r?.until > Date.now()) body.ref = r.code; } catch {}
    const order = await api("checkout", { method: "POST", body });
    if (order.checkout_url) { location.href = order.checkout_url; return; }
    if (!window.Cashfree) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
        s.onload = resolve;
        s.onerror = () => reject(new Error("Couldn't load the payment page. Check your connection and try again."));
        document.head.append(s);
      });
    }
    // Cashfree doesn't throw when it can't open: it answers with an error, which the buyer should see.
    const r = await window.Cashfree({ mode: order.mode }).checkout({ paymentSessionId: order.payment_session_id, redirectTarget: "_self" });
    if (r?.error) throw new Error(`${r.error.message || "The payment page didn't open."} Please try again, or email info@heyranks.com.`);
  }

  /** Back from the payment page: the browser shows our page exactly as it was left, with its button still waiting. */
  const onReturn = reset => addEventListener("pageshow", e => { if (e.persisted) reset(); });

  function initials(user) {
    const src = (user.name || user.email || "?").replace(/\(.*\)/, "").trim();
    return src.split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
  }

  // ─── charts (SVG, single series) ────────────────────────────────────────────
  const NS = "http://www.w3.org/2000/svg";
  function el(tag, attrs = {}, parent) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.append(n);
    return n;
  }
  function niceTicks(max, count = 4) {
    if (max <= 0) return [0, 1, 2, 3, 4];
    const raw = max / count, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
    const top = Math.ceil(max / step) * step;
    return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => +(i * step).toFixed(6));
  }
  function tooltip(box) {
    let t = box.querySelector(".tooltip");
    if (!t) { t = document.createElement("div"); t.className = "tooltip hidden"; box.append(t); }
    return {
      show(x, y, value, label) {
        t.replaceChildren();
        const b = document.createElement("b");
        const k = document.createElement("i"); k.className = "k";
        b.append(k, document.createTextNode(value));
        const s = document.createElement("span"); s.textContent = label;
        t.append(b, s);
        t.classList.remove("hidden");
        const w = box.clientWidth;
        t.style.left = Math.min(Math.max(x, 60), w - 60) + "px";
        t.style.top = y + "px";
      },
      hide() { t.classList.add("hidden"); },
    };
  }
  /** Redraws on resize. draw(width) must fully render into `box`. */
  function responsive(box, draw) {
    box._ro?.disconnect();
    let last = 0;
    const ro = new ResizeObserver(() => { const w = Math.floor(box.clientWidth); if (w && w !== last) { last = w; draw(w); } });
    ro.observe(box);
    box._ro = ro;
  }
  function emptyChart(svg, w, h, msg) {
    const t = el("text", { x: w / 2, y: h / 2, "text-anchor": "middle", class: "empty" }, svg);
    t.textContent = msg;
  }

  /**
   * points: [{ x: "label for axis", tip: "label for tooltip", y: number }], oldest first.
   * opts: { yMax, ticks, format(v), height, label, empty, measuredUntil }
   * measuredUntil: index of the last measured point; later points are a projection, drawn dashed with no area.
   */
  function lineChart(box, points, opts = {}) {
    const H = opts.height || 220, M = { t: 14, r: 44, b: 26, l: 34 };
    const format = opts.format || (v => String(v));
    responsive(box, W => {
      box.replaceChildren();
      const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.label || "Line chart", tabindex: 0 });
      box.append(svg);
      const ticks = opts.ticks || niceTicks(Math.max(...points.map(p => p.y), 1));
      const yMax = opts.yMax ?? ticks[ticks.length - 1];
      const pw = W - M.l - M.r, ph = H - M.t - M.b;
      const X = i => M.l + (points.length < 2 ? pw / 2 : (i / (points.length - 1)) * pw);
      const Y = v => M.t + ph - (v / yMax) * ph;

      for (const t of ticks) {
        el("line", { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t), class: "grid-line" }, svg);
        el("text", { x: M.l - 8, y: Y(t) + 4, "text-anchor": "end", class: "axis-text" }, svg).textContent = format(t);
      }
      if (!points.length) return emptyChart(svg, W, H, opts.empty || "No data yet");

      const xCount = Math.min(points.length, Math.max(2, Math.floor(pw / 90)));
      const shown = new Set(Array.from({ length: xCount }, (_, i) => Math.round(i * (points.length - 1) / Math.max(1, xCount - 1))));
      shown.forEach(i => {
        const anchor = points.length === 1 ? "middle" : i === 0 ? "start" : i === points.length - 1 ? "end" : "middle";
        el("text", { x: X(i), y: H - 6, "text-anchor": anchor, class: "axis-text" }, svg).textContent = points[i].x;
      });

      const li = points.length - 1;
      const seg = (a, b) => points.slice(a, b + 1).map((p, k) => `${k ? "L" : "M"}${X(a + k).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
      const lm = Math.max(0, Math.min(li, opts.measuredUntil ?? li));
      if (lm > 0) {
        const d = seg(0, lm);
        el("path", { d: `${d}L${X(lm)},${Y(0)}L${X(0)},${Y(0)}Z`, class: "series-area" }, svg);
        el("path", { d, class: "series-line" }, svg);
      }
      if (lm < li) {
        el("path", { d: seg(lm, li), class: "series-line projected" }, svg);
        el("circle", { cx: X(lm), cy: Y(points[lm].y), r: 4.5, class: "series-dot" }, svg);
      }
      el("circle", { cx: X(li), cy: Y(points[li].y), r: 4.5, class: lm < li ? "series-dot projected" : "series-dot" }, svg);
      el("text", { x: X(li) + 9, y: Y(points[li].y) + 4, class: "end-label" }, svg).textContent = format(points[li].y);

      // Hover / keyboard layer: crosshair snaps to the nearest period.
      const cross = el("line", { y1: M.t, y2: M.t + ph, class: "crosshair", visibility: "hidden" }, svg);
      const dot = el("circle", { r: 4.5, class: "series-dot", visibility: "hidden" }, svg);
      const tip = tooltip(box);
      let cur = -1;
      const show = i => {
        cur = Math.max(0, Math.min(li, i));
        const x = X(cur), y = Y(points[cur].y);
        cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
        dot.setAttribute("cx", x); dot.setAttribute("cy", y); dot.setAttribute("visibility", "visible");
        const scale = box.clientWidth / W;
        tip.show(x * scale, y * scale, format(points[cur].y), points[cur].tip || points[cur].x);
      };
      const hide = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hide(); };
      const hit = el("rect", { x: M.l - 10, y: 0, width: pw + 20, height: H, fill: "transparent" }, svg);
      hit.addEventListener("pointermove", e => {
        const r = svg.getBoundingClientRect();
        const px = (e.clientX - r.left) * (W / r.width);
        show(points.length < 2 ? 0 : Math.round(((px - M.l) / pw) * li));
      });
      hit.addEventListener("pointerleave", hide);
      svg.addEventListener("focus", () => show(cur < 0 ? li : cur));
      svg.addEventListener("blur", hide);
      svg.addEventListener("keydown", e => {
        if (e.key === "ArrowLeft") { show(cur - 1); e.preventDefault(); }
        if (e.key === "ArrowRight") { show(cur + 1); e.preventDefault(); }
      });
    });
  }

  /** Columns from one baseline. points: [{ x, tip, y }], oldest first. opts: { format, height, label, empty } */
  function barChart(box, points, opts = {}) {
    const H = opts.height || 180, M = { t: 10, r: 8, b: 26, l: 40 };
    const format = opts.format || compact;
    responsive(box, W => {
      box.replaceChildren();
      const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.label || "Bar chart" });
      box.append(svg);
      const max = Math.max(0, ...points.map(p => p.y));
      const ticks = niceTicks(max);
      const yMax = ticks[ticks.length - 1] || 1;
      const pw = W - M.l - M.r, ph = H - M.t - M.b;
      const Y = v => M.t + ph - (v / yMax) * ph;
      for (const t of ticks) {
        el("line", { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t), class: "grid-line" }, svg);
        el("text", { x: M.l - 8, y: Y(t) + 4, "text-anchor": "end", class: "axis-text" }, svg).textContent = format(t);
      }
      if (!points.length || max === 0) return emptyChart(svg, W, H, opts.empty || "Nothing yet in this range");

      const slot = pw / points.length;
      const bw = Math.max(1, Math.min(24, slot - 2)); // 2px surface gap between neighbours
      const tip = tooltip(box);
      const bars = points.map((p, i) => {
        const x = M.l + i * slot + (slot - bw) / 2, h = (p.y / yMax) * ph, y = M.t + ph - h;
        const r = Math.min(4, h, bw / 2);
        if (h <= 0) return null;
        return el("path", {
          d: `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${y + h}Z`,
          class: "series-bar",
        }, svg);
      });
      [0, Math.floor((points.length - 1) / 2), points.length - 1].filter((v, i, a) => a.indexOf(v) === i).forEach((i, k, arr) => {
        const anchor = arr.length === 1 ? "middle" : k === 0 ? "start" : k === arr.length - 1 ? "end" : "middle";
        const x = anchor === "start" ? M.l + i * slot : anchor === "end" ? M.l + (i + 1) * slot : M.l + (i + .5) * slot;
        el("text", { x, y: H - 6, "text-anchor": anchor, class: "axis-text" }, svg).textContent = points[i].x;
      });
      // Each slot is its own hit target (wider than the bar), so thin bars are still easy to hover.
      points.forEach((p, i) => {
        const hit = el("rect", { x: M.l + i * slot, y: M.t, width: slot, height: ph, fill: "transparent" }, svg);
        hit.addEventListener("pointerenter", () => {
          bars.forEach((b, j) => b?.classList.toggle("dim", j !== i));
          const scale = box.clientWidth / W;
          tip.show((M.l + (i + .5) * slot) * scale, Y(p.y) * scale, format(p.y), p.tip || p.x);
        });
      });
      svg.addEventListener("pointerleave", () => { bars.forEach(b => b?.classList.remove("dim")); tip.hide(); });
    });
  }

  /**
   * Horizontal bars, one per row, sharing one scale. HTML, so labels wrap and it prints.
   * rows: [{ label, value (number|null), display?, tip?, you? }]. null = not measured (drawn as an empty track).
   * opts: { max, format(v), label, empty }. "you" rows use the series colour; others are neutral.
   */
  function hbarChart(box, rows, opts = {}) {
    const format = opts.format || (v => fmt(v));
    const max = opts.max ?? Math.max(1, ...rows.map(r => r.value || 0));
    if (!rows.length) { box.innerHTML = `<p class="muted small">${esc(opts.empty || "Nothing to show yet.")}</p>`; return; }
    box.innerHTML = `<div class="hbars" role="list" aria-label="${esc(opts.label || "Bar chart")}">${rows.map(r => {
      const pct = r.value === null || r.value === undefined ? 0 : Math.max(0, Math.min(100, (r.value / max) * 100));
      const shown = r.display ?? (r.value === null || r.value === undefined ? "–" : format(r.value));
      return `<div class="hbar${r.you ? " you" : ""}" role="listitem" title="${esc(r.tip || `${r.label}: ${shown}`)}">
        <span class="hbar-label">${esc(r.label)}</span>
        <span class="hbar-track"><span class="hbar-fill" style="width:${pct.toFixed(1)}%"></span></span>
        <span class="hbar-value">${esc(String(shown))}</span></div>`;
    }).join("")}</div>`;
  }

  /**
   * One bar split into status segments (e.g. issues by severity), with a legend that carries the counts, so
   * identity never depends on colour alone. segments: [{ label, value, cls }] where cls is a status class.
   */
  function segmentBar(box, segments, opts = {}) {
    const total = segments.reduce((t, x) => t + (x.value || 0), 0);
    if (!total) { box.innerHTML = `<p class="muted small">${esc(opts.empty || "Nothing to show.")}</p>`; return; }
    box.innerHTML = `<div class="segbar" role="img" aria-label="${esc(opts.label || "")}: ${segments.map(x => `${x.value} ${x.label}`).join(", ")}">
      ${segments.filter(x => x.value).map(x => `<span class="seg ${x.cls}" style="flex:${x.value}" title="${esc(`${x.label}: ${x.value}`)}"></span>`).join("")}</div>
      <ul class="seg-legend">${segments.map(x => `<li><i class="seg ${x.cls}"></i>${esc(x.label)} <b>${fmt(x.value)}</b></li>`).join("")}</ul>`;
  }

  /**
   * Core Web Vitals against Google's thresholds. metrics: [{ name, value, good, poor, unit: "ms"|"" , scaleMax, source }].
   * The track shows the good / needs-improvement / poor zones; the marker is the measured value. Status is
   * written out in words next to the number.
   */
  function vitalsChart(box, metrics) {
    const show = (v, unit) => (v === null || v === undefined ? "–" : unit === "ms" ? (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`) : Number(v).toFixed(2));
    box.innerHTML = `<div class="vitals">${metrics.map(m => {
      const has = m.value !== null && m.value !== undefined;
      const st = !has ? ["", "Not measured"] : m.value <= m.good ? ["good", "Good"] : m.value <= m.poor ? ["warn", "Needs improvement"] : ["bad", "Poor"];
      const max = Math.max(m.scaleMax, has ? m.value : 0);
      const at = v => Math.min(100, (v / max) * 100);
      return `<div class="vital">
        <div class="vital-head"><span>${esc(m.name)}</span><span><b>${show(m.value, m.unit)}</b> <span class="badge ${st[0]}">${st[1]}</span></span></div>
        <div class="vital-track" aria-hidden="true"><span class="z good" style="width:${at(m.good)}%"></span><span class="z warn" style="width:${at(m.poor) - at(m.good)}%"></span><span class="z bad" style="flex:1"></span>
          ${has ? `<span class="vital-mark" style="left:${at(m.value)}%"></span>` : ""}</div>
        <div class="vital-foot muted small"><span>Good ≤ ${show(m.good, m.unit)}</span><span>${esc(m.source || "")}</span></div></div>`;
    }).join("")}</div>`;
  }

  /** Download rows as CSV. Cells that a spreadsheet would run as a formula are prefixed with an apostrophe. */
  function downloadCsv(filename, header, rows) {
    const cell = v => {
      let t = v === null || v === undefined ? "" : String(v);
      if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
      return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const csv = [header, ...rows].map(r => r.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    a.download = filename;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ─── audit progress (report page and dashboard show the same steps) ──────
  const AUDIT_STEPS = [
    ["collect", "Site-wide settings, DNS and speed test"],
    ["crawl", "Reading your pages"],
    ["links", "Checking links"],
    ["modules", "Competitor, keyword and AI data"],
    ["analyze", "Writing your findings and plan"],
  ];
  const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`; };

  /** Where a queued/running audit is: { step (0-based, -1 = waiting), pct, elapsed, quiet } using the server's clock (a.now). */
  function auditStatus(a) {
    const now = Date.parse(a.now) || Date.now();
    const step = a.status === "queued" && !a.stage ? -1 : Math.max(0, AUDIT_STEPS.findIndex(([k]) => k === (a.stage || "collect")));
    const crawlPct = a.page_limit ? Math.min(1, (a.pages_crawled || 0) / a.page_limit) : 0;
    const pct = step < 0 ? 2 : [5, 10 + Math.round(crawlPct * 60), 72, 82, 94][step];
    const started = Date.parse(a.started_at || a.created_at);
    return { step, pct, elapsed: started ? now - started : 0, quiet: a.updated_at ? now - Date.parse(a.updated_at) : 0 };
  }

  /** The progress block: bar, the five steps with ticks, what's happening now, and a note if it's gone quiet. */
  function auditProgress(a) {
    const { step, pct, elapsed, quiet } = auditStatus(a);
    const items = AUDIT_STEPS.map(([key, label], i) => {
      const st = i < step ? "done" : i === step ? "now" : "todo";
      const pages = key === "crawl" && st !== "todo" ? ` · ${a.pages_crawled || 0}${st === "now" ? ` of up to ${a.page_limit}` : ""} pages` : "";
      const icon = st === "done" ? "✓" : st === "now" ? `<span class="spinner"></span>` : String(i + 1);
      return `<li class="${st}"${st === "now" ? ` aria-current="step"` : ""}><span class="ic" aria-hidden="true">${icon}</span><span>${esc(label)}${pages}<span class="sr-only">${st === "done" ? " (done)" : st === "now" ? " (in progress)" : ""}</span></span></li>`;
    }).join("");
    const head = step < 0 ? "Waiting to start. This usually takes a few seconds." : `Step ${step + 1} of ${AUDIT_STEPS.length} · started ${dur(elapsed)} ago`;
    const quietNote = quiet > 90_000 ? `<p class="audit-quiet">No update for ${dur(quiet)}. Long audits pause between runs and carry on by themselves; this page checks again every few seconds.</p>` : "";
    return `<p class="audit-head">${head}</p>
      <div class="meter" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Audit progress"><div style="width:${pct}%;background:var(--series)"></div></div>
      <ol class="audit-steps">${items}</ol>
      ${a.note ? `<p class="audit-now"><b>Right now:</b> ${esc(a.note)}</p>` : ""}${quietNote}`;
  }

  /** One line for small spaces (the dashboard card). */
  function auditLine(a) {
    const { step } = auditStatus(a);
    if (step < 0) return "Waiting to start…";
    const [key, label] = AUDIT_STEPS[step];
    return `Step ${step + 1} of ${AUDIT_STEPS.length}: ${label}${key === "crawl" ? ` (${a.pages_crawled || 0} of up to ${a.page_limit} pages)` : ""}`;
  }

  /** Show/Hide buttons, and (for a new password) a rough strength meter: <span data-strength="input id">. */
  function passwordBoxes() {
    document.querySelectorAll("[data-toggle]").forEach(b => b.addEventListener("click", () => {
      const i = document.getElementById(b.dataset.toggle), show = i.type === "password";
      i.type = show ? "text" : "password";
      b.textContent = show ? "Hide" : "Show";
      b.setAttribute("aria-pressed", show);
    }));
    document.querySelectorAll("[data-strength]").forEach(el => {
      const input = document.getElementById(el.dataset.strength);
      input.addEventListener("input", () => {
        const p = input.value, kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(r => r.test(p)).length;
        const s = p.length < 8 || new Set(p).size < 4 || /^\d+$/.test(p) ? 0 : p.length >= 16 || (p.length >= 12 && kinds >= 3) ? 2 : kinds >= 2 || p.length >= 12 ? 1 : 0;
        el.innerHTML = p ? `<span class="pw-bars s${s}" aria-hidden="true"><i></i><i></i><i></i></span>${["Too weak", "OK", "Strong"][s]}` : "";
      });
    });
  }

  window.HR = { passwordBoxes, api, esc, fmt, compact, money, date, ago, toast, checkout, onReturn, initials, scoreClass, scoreWord, signed, lineChart, barChart, hbarChart, segmentBar, vitalsChart, downloadCsv, auditProgress, auditLine, AUDIT_STEPS };
})();
