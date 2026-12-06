"use strict";

/* ============================================================
   Trend Tracker — single-view app.
   Views: markets (search + browse + movers), watch, learn, forecast, detail.
   Renders with DOM APIs only (no innerHTML), so data is never parsed as markup.
   ============================================================ */

const SVG_NS = "http://www.w3.org/2000/svg";
const RANGES = [["1M", 21], ["3M", 63], ["1Y", 252], ["2Y", Infinity]];
const SORTS = [["name", "A–Z"], ["d", "1D"], ["w", "1W"], ["mo", "1M"], ["ytd", "YTD"]];
const MARKET_CHIPS = [["ALL", "All"], ["US", "US"], ["IN", "India"], ["FUNDS", "Funds"]];
const PALETTE = ["#7dd3fc", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#f0abfc", "#67e8f9", "#bef264"];
const PAGE = 60;

const state = {
  index: null,
  universe: null,
  scorecard: null,
  items: new Map(),
  trackedBySymbol: new Map(),
  view: "markets",
  token: 0,
  detailFrom: "markets",
  query: "",
  market: "ALL",
  sort: "name",
  limit: PAGE,
  resultsEl: null,
  gid: 0,
};

/* ---------- DOM helpers ---------- */

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

const view = () => document.getElementById("view");
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/* ---------- formatting ---------- */

function pctText(v, digits = 2) {
  if (!isNum(v)) return "—";
  const s = (v * 100).toFixed(digits) + "%";
  return v > 0 ? "+" + s : s;
}

function plainPct(v, digits = 1) {
  return isNum(v) ? (v * 100).toFixed(digits) + "%" : "—";
}

function trendClass(v) {
  if (!isNum(v) || v === 0) return "flat";
  return v > 0 ? "up" : "down";
}

function money(v, currency, digits = 2) {
  if (!isNum(v)) return "—";
  const locale = currency === "INR" ? "en-IN" : "en-US";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: Math.min(2, digits),
    maximumFractionDigits: digits,
  }).format(v);
}

function fmtInt(n) {
  return new Intl.NumberFormat("en-US").format(n);
}

function pill(v, label) {
  return h("span", { class: "pill " + trendClass(v) }, label ?? pctText(v));
}

function initials(name, symbol) {
  if (symbol && /^[A-Za-z]{1,5}$/.test(symbol)) return symbol.slice(0, 2);
  const words = String(name || symbol || "?").split(/\s+/).filter(Boolean);
  return (words[0]?.[0] || "?") + (words[1]?.[0] || "");
}

function colorFor(seed) {
  let sum = 0;
  for (const ch of String(seed)) sum = (sum * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[sum % PALETTE.length];
}

function avatar(label, seed) {
  const c = colorFor(seed);
  return h("div", {
    class: "avatar",
    style: `background: linear-gradient(135deg, ${c}, #a78bfa);`,
    "aria-hidden": "true",
  }, label.toUpperCase());
}

function tagFor(row) {
  if (row.t === "mutual_fund") return "MF";
  if (row.t === "etf") return "ETF";
  return row.m === "IN" ? "NSE" : "US";
}

/* ---------- data loading ---------- */

async function getJSON(path) {
  const res = await fetch("data/" + path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

function loadItem(id) {
  if (!state.items.has(id)) {
    state.items.set(id, getJSON(`${id}.json`).catch((err) => {
      state.items.delete(id);
      throw err;
    }));
  }
  return state.items.get(id);
}

function holdings() {
  return state.index.items.filter((i) => i.role !== "benchmark");
}

function benchmarks() {
  return state.index.items.filter((i) => i.role === "benchmark");
}

function trackedIdFor(row) {
  return state.trackedBySymbol.get(row.y || row.s) || null;
}

/* ---------- charts ---------- */

function sparkline(rows, height = 56) {
  const closes = rows.map((r) => r.c).filter(isNum);
  if (closes.length < 2) return h("div", { class: "faint small" }, "No chart yet");
  const W = 300, H = 100;
  const lo = Math.min(...closes), hi = Math.max(...closes);
  const span = hi - lo || 1;
  const n = rows.length;
  const x = (i) => (i / (n - 1)) * W;
  const y = (v) => H - 6 - ((v - lo) / span) * (H - 12);
  let d = "";
  let first = null, last = null;
  rows.forEach((r, i) => {
    if (!isNum(r.c)) return;
    if (first === null) first = i;
    last = i;
    d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(r.c).toFixed(1);
  });
  const up = closes[closes.length - 1] >= closes[0];
  const color = up ? "#34d399" : "#fb7185";
  const id = "sp" + (++state.gid);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  const defs = svgEl("defs");
  const grad = svgEl("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl("stop", { offset: "0%", "stop-color": color, "stop-opacity": 0.28 }),
              svgEl("stop", { offset: "100%", "stop-color": color, "stop-opacity": 0 }));
  defs.append(grad);
  const area = d + ` L${x(last).toFixed(1)} ${H} L${x(first).toFixed(1)} ${H} Z`;
  svg.append(defs, svgEl("path", { d: area, fill: `url(#${id})` }),
             svgEl("path", { d, fill: "none", stroke: color, "stroke-width": 2.2, "vector-effect": "non-scaling-stroke", "stroke-linejoin": "round" }));
  return h("div", { class: "spark", style: `height:${height}px` }, svg);
}

function areaChart(rows, currency) {
  const W = 640, H = 260, PL = 8, PR = 8, PT = 16, PB = 22;
  const n = rows.length;
  const values = rows.flatMap((r) => [r.c, r.s50, r.s200]).filter(isNum);
  if (values.length < 2) return h("p", { class: "muted" }, "Not enough history to draw a chart yet.");

  const lo = Math.min(...values), hi = Math.max(...values);
  const pad = (hi - lo) * 0.08 || 1;
  const L = lo - pad, R = hi + pad;
  const x = (i) => PL + (n < 2 ? 0 : (i / (n - 1)) * (W - PL - PR));
  const y = (v) => PT + (1 - (v - L) / (R - L)) * (H - PT - PB);

  const pathFor = (key) => {
    let d = "";
    rows.forEach((r, i) => {
      if (!isNum(r[key])) return;
      d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(r[key]).toFixed(1);
    });
    return d;
  };

  const firstIdx = rows.findIndex((r) => isNum(r.c));
  let lastIdx = n - 1;
  while (lastIdx > 0 && !isNum(rows[lastIdx].c)) lastIdx--;
  const up = rows[lastIdx].c >= rows[firstIdx].c;
  const color = up ? "#34d399" : "#fb7185";
  const line = pathFor("c");
  const area = `${line} L${x(lastIdx).toFixed(1)} ${H - PB} L${x(firstIdx).toFixed(1)} ${H - PB} Z`;

  const id = "ca" + (++state.gid);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Price chart" });
  const defs = svgEl("defs");
  const grad = svgEl("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl("stop", { offset: "0%", "stop-color": color, "stop-opacity": 0.32 }),
              svgEl("stop", { offset: "100%", "stop-color": color, "stop-opacity": 0 }));
  defs.append(grad);
  svg.append(defs);

  for (const f of [0.25, 0.5, 0.75]) {
    const gy = PT + f * (H - PT - PB);
    svg.append(svgEl("line", { x1: PL, x2: W - PR, y1: gy, y2: gy, stroke: "rgba(255,255,255,0.06)", "stroke-dasharray": "3 5" }));
  }
  svg.append(
    svgEl("path", { d: area, fill: `url(#${id})` }),
    svgEl("path", { d: pathFor("s200"), fill: "none", stroke: "#c084fc", "stroke-width": 1.4, opacity: 0.85, "stroke-dasharray": "4 4" }),
    svgEl("path", { d: pathFor("s50"), fill: "none", stroke: "#fbbf24", "stroke-width": 1.4, opacity: 0.9 }),
    svgEl("path", { d: line, fill: "none", stroke: color, "stroke-width": 2.4, "stroke-linejoin": "round", "stroke-linecap": "round" }),
  );

  const cross = svgEl("line", { y1: PT, y2: H - PB, stroke: "rgba(255,255,255,0.35)", visibility: "hidden" });
  const dot = svgEl("circle", { r: 4.5, fill: color, stroke: "#06080f", "stroke-width": 2, visibility: "hidden" });
  const overlay = svgEl("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent" });
  svg.append(cross, dot, overlay);

  const tip = h("div", { class: "tip", role: "status" });
  const wrap = h("div", { class: "chart" }, svg, tip);

  const show = (evt) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !isNum(evt.clientX)) return;
    const px = ((evt.clientX - rect.left) / rect.width) * W;
    let idx = Math.round(((px - PL) / (W - PL - PR)) * (n - 1));
    idx = Math.max(0, Math.min(n - 1, idx));
    let j = idx;
    while (j >= 0 && !(rows[j] && isNum(rows[j].c))) j--;
    if (j < 0) return;
    const r = rows[j];
    cross.setAttribute("x1", x(j)); cross.setAttribute("x2", x(j));
    cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x(j)); dot.setAttribute("cy", y(r.c));
    dot.setAttribute("visibility", "visible");
    tip.textContent = `${r.d} · ${money(r.c, currency)}`;
    tip.style.display = "block";
    tip.style.left = `${(x(j) / W) * 100}%`;
  };
  const hide = () => {
    cross.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
    tip.style.display = "none";
  };
  overlay.addEventListener("pointermove", show);
  overlay.addEventListener("pointerdown", show);
  overlay.addEventListener("pointerleave", hide);
  return wrap;
}

/* ---------- row components ---------- */

function universeRow(u) {
  const isFund = u.t === "mutual_fund";
  const tracked = trackedIdFor(u) !== null;
  return h("button", { type: "button", class: "row", onclick: () => openUniverse(u) },
    avatar(initials(u.n, u.s), u.s),
    h("div", { class: "row-main" },
      h("div", { class: "row-top" },
        h("span", { class: "sym" }, u.s),
        h("span", { class: "tag" }, tagFor(u)),
        tracked ? h("span", { class: "tag track" }, "Tracked") : null),
      h("div", { class: "name" }, u.n)),
    h("div", { class: "row-right" },
      h("div", { class: "price" }, money(u.p, u.c, isFund ? 4 : 2)),
      isFund
        ? h("span", { class: "pill flat" }, u.dt ? "NAV " + u.dt : "NAV")
        : pill(u.d)));
}

function moverRow(u) {
  return h("button", { type: "button", class: "mover-row", onclick: () => openUniverse(u), style: "background:none;border:0;border-top:1px solid var(--line);width:100%;text-align:left;color:inherit;" },
    h("b", {}, u.s), pill(u.d));
}

function trackedCard(item) {
  const rows = item.history.slice(-63);
  return h("button", { type: "button", class: "card tcard", onclick: () => openDetail(item.id, state.view) },
    h("div", { class: "tcard-head" },
      h("div", {},
        h("div", { class: "tcard-name" }, item.name),
        h("div", { class: "faint small" }, `${item.symbol || item.id} · ${item.market}`)),
      h("div", { style: "text-align:right" },
        h("div", { class: "price num" }, money(item.last_price, item.currency)),
        pill(item.day_change, "1D " + pctText(item.day_change)))),
    sparkline(rows),
    h("div", { class: "stats3" },
      statCell("1M", pctText(item.metrics.return_1m), trendClass(item.metrics.return_1m)),
      statCell("YTD", pctText(item.metrics.return_ytd), trendClass(item.metrics.return_ytd)),
      statCell("Vol", plainPct(item.metrics.volatility_1y, 0), "")));
}

function statCell(label, value, cls) {
  return h("div", { class: "stat" }, h("small", {}, label), h("b", { class: cls }, value));
}

function tile(label, value, cls = "") {
  return h("div", { class: "card tile" }, h("small", {}, label), h("b", { class: cls }, value));
}

function sectionHead(title, meta) {
  return h("div", { class: "section-head" }, h("h2", {}, title), meta ? h("span", {}, meta) : null);
}

function skeletons(n = 5) {
  return h("div", { class: "list" }, ...Array.from({ length: n }, () => h("div", { class: "skeleton" })));
}

/* ---------- search and ranking ---------- */

function scoreRow(row, q) {
  const s = row.s.toLowerCase();
  const n = row.n.toLowerCase();
  if (s === q) return 100;
  if (s.startsWith(q)) return 90;
  if (n.split(/\s+/).some((w) => w.startsWith(q))) return 75;
  if (n.startsWith(q)) return 72;
  if (s.includes(q)) return 50;
  if (n.includes(q)) return 40;
  return 0;
}

function searchRows(rows, query) {
  const q = query.toLowerCase();
  const hits = [];
  for (const row of rows) {
    const score = scoreRow(row, q);
    if (score > 0) hits.push({ row, score, tracked: trackedIdFor(row) ? 1 : 0 });
  }
  hits.sort((a, b) => b.score - a.score || b.tracked - a.tracked || a.row.n.length - b.row.n.length);
  return hits.map((x) => x.row);
}

function marketRows() {
  const all = state.universe.rows;
  switch (state.market) {
    case "US": return all.filter((r) => r.m === "US");
    case "IN": return all.filter((r) => r.m === "IN" && r.t !== "mutual_fund");
    case "FUNDS": return all.filter((r) => r.t === "mutual_fund");
    default: return all;
  }
}

const SORT_KEYS = { d: "d", w: "w", mo: "mo", ytd: "ytd" };

function sortRows(rows) {
  if (state.sort === "name") {
    return [...rows].sort((a, b) => a.n.localeCompare(b.n));
  }
  const key = SORT_KEYS[state.sort];
  return [...rows].sort((a, b) => {
    const va = isNum(a[key]) ? a[key] : -Infinity;
    const vb = isNum(b[key]) ? b[key] : -Infinity;
    return vb - va;
  });
}

/* ---------- markets view ---------- */

function renderMarkets() {
  const root = view();
  root.replaceChildren();
  if (!state.universe) {
    root.append(
      h("h1", { class: "h-title" }, "Markets"),
      h("div", { class: "banner" }, "The full market directory is not available yet. Your watchlist still works from the Watchlist tab."),
    );
    return;
  }

  const input = h("input", {
    type: "search",
    id: "q",
    placeholder: `Search ${fmtInt(state.universe.rows.length)} stocks and funds`,
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
    "aria-label": "Search stocks and funds",
    value: state.query,
  });
  const wrap = h("div", { class: "search" + (state.query ? " has-value" : "") },
    h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, svgEl("circle", { cx: 11, cy: 11, r: 6.5 }), svgEl("path", { d: "M16 16l4.5 4.5" })),
    input,
    h("button", {
      type: "button",
      class: "clear",
      "aria-label": "Clear search",
      onclick: () => {
        input.value = "";
        state.query = "";
        wrap.classList.remove("has-value");
        state.limit = PAGE;
        renderResults();
        input.focus();
      },
    }, "✕"));
  input.addEventListener("input", () => {
    state.query = input.value.trim();
    state.limit = PAGE;
    wrap.classList.toggle("has-value", input.value.length > 0);
    renderResults();
  });

  const chips = h("div", { class: "chips", role: "group", "aria-label": "Market" },
    ...MARKET_CHIPS.map(([key, label]) => h("button", {
      type: "button",
      class: "chip",
      "aria-pressed": state.market === key ? "true" : "false",
      onclick: () => { state.market = key; state.limit = PAGE; renderMarkets(); },
    }, label)));

  const sortBar = h("div", { class: "sortbar" },
    h("span", { class: "faint small" }, state.query ? "Best match first" : "Sorted by"),
    h("div", { class: "seg", role: "group", "aria-label": "Sort" },
      ...SORTS.map(([key, label]) => h("button", {
        type: "button",
        "aria-pressed": state.sort === key ? "true" : "false",
        onclick: () => { state.sort = key; renderMarkets(); },
      }, label))));

  state.resultsEl = h("div", { id: "results" });

  root.append(
    h("h1", { class: "h-title" }, "Markets"),
    h("p", { class: "h-sub" }, `Every listed US stock and ETF, every NSE equity, and every AMFI mutual fund.`),
    wrap,
    chips,
    sortBar,
    state.resultsEl,
  );
  renderResults();
  if (state.query) input.focus({ preventScroll: true });
}

function renderResults() {
  const el = state.resultsEl;
  if (!el) return;
  el.replaceChildren();
  const rows = marketRows();

  if (state.query) {
    const hits = searchRows(rows, state.query);
    if (!hits.length) {
      el.append(h("div", { class: "empty" }, `No match for “${state.query}”. Try the company name or the NSE symbol.`));
      return;
    }
    el.append(sectionHead("Results", `${fmtInt(hits.length)} found`));
    el.append(h("div", { class: "list" }, ...hits.slice(0, state.limit).map(universeRow)));
    if (hits.length > state.limit) el.append(moreButton(hits.length));
    return;
  }

  if (state.market !== "FUNDS") {
    const movers = rows.filter((r) => r.t !== "mutual_fund" && isNum(r.d));
    const up = movers.filter((r) => r.d > 0).sort((a, b) => b.d - a.d).slice(0, 5);
    const down = movers.filter((r) => r.d < 0).sort((a, b) => a.d - b.d).slice(0, 5);
    if (up.length || down.length) {
      el.append(sectionHead("Movers today", "Stocks and ETFs"));
      el.append(h("div", { class: "movers" },
        h("div", { class: "card mover" }, h("h3", {}, "Gainers"), ...up.map(moverRow)),
        h("div", { class: "card mover" }, h("h3", {}, "Losers"), ...down.map(moverRow))));
    }
  }

  const ordered = sortRows(rows);
  el.append(sectionHead("Browse", `${fmtInt(ordered.length)} listings`));
  el.append(h("div", { class: "list" }, ...ordered.slice(0, state.limit).map(universeRow)));
  if (ordered.length > state.limit) el.append(moreButton(ordered.length));
}

function moreButton(total) {
  return h("button", {
    type: "button",
    class: "more",
    onclick: () => { state.limit += PAGE; renderResults(); },
  }, `Show more (${fmtInt(Math.min(state.limit, total))} of ${fmtInt(total)})`);
}

function openUniverse(u) {
  const id = trackedIdFor(u);
  if (id) openDetail(id, "markets");
  else renderUntracked(u);
}

/* ---------- detail views ---------- */

function backButton(to) {
  return h("button", { type: "button", class: "back", onclick: () => { state.view = to; render(); } },
    "← Back");
}

async function openDetail(id, from) {
  state.detailFrom = from === "detail" ? state.detailFrom : from;
  state.view = "detail";
  const token = ++state.token;
  const root = view();
  root.replaceChildren(backButton(state.detailFrom), skeletons(2));
  window.scrollTo({ top: 0 });
  try {
    const item = await loadItem(id);
    if (token !== state.token) return;
    renderDetail(item);
  } catch (err) {
    root.replaceChildren(backButton(state.detailFrom),
      h("div", { class: "banner" }, "Could not load this item: " + err.message));
  }
}

function renderDetail(item) {
  const root = view();
  root.replaceChildren();
  const m = item.metrics;
  const sym = item.symbol || item.id;
  let days = 63;
  const chartHost = h("div");
  const rangeBar = h("div", { class: "range", role: "group", "aria-label": "Chart range" },
    ...RANGES.map(([label, n]) => h("button", {
      type: "button",
      "aria-pressed": n === days ? "true" : "false",
      onclick: (ev) => {
        days = n;
        for (const b of rangeBar.querySelectorAll("button")) {
          b.setAttribute("aria-pressed", b === ev.currentTarget ? "true" : "false");
        }
        const rows = n === Infinity ? item.history : item.history.slice(-n);
        chartHost.replaceChildren(areaChart(rows, item.currency));
      },
    }, label)));
  chartHost.append(areaChart(item.history.slice(-days), item.currency));

  const bands = (item.forecast && item.forecast.bands) || [];
  const bt = (item.forecast && item.forecast.backtests) || {};

  root.append(
    backButton(state.detailFrom),
    h("section", { class: "card hero" },
      h("div", { class: "hero-top" },
        avatar(initials(item.name, sym), sym),
        h("div", {},
          h("h2", {}, item.name),
          h("div", { class: "faint small" }, `${sym} · ${item.market} · ${item.type.replace("_", " ")}`))),
      h("div", { class: "hero-price num" }, money(item.last_price, item.currency)),
      h("div", { class: "row-top" },
        pill(item.day_change, "1D " + pctText(item.day_change)),
        h("span", { class: "hero-meta" }, `Last close ${item.last_date}${item.stale ? " · stale: last update failed" : ""}`))),
    h("section", { class: "card", style: "padding:14px" },
      rangeBar, chartHost,
      h("div", { class: "legend" },
        h("span", {}, h("i", { style: "background:#7dd3fc" }), "Price"),
        h("span", {}, h("i", { style: "background:#fbbf24" }), "50-day avg"),
        h("span", {}, h("i", { style: "background:#c084fc" }), "200-day avg"))),
    h("div", { class: "tiles" },
      tile("1 week", pctText(m.return_1w), trendClass(m.return_1w)),
      tile("1 month", pctText(m.return_1m), trendClass(m.return_1m)),
      tile("3 months", pctText(m.return_3m), trendClass(m.return_3m)),
      tile("1 year", pctText(m.return_1y), trendClass(m.return_1y)),
      tile("Year to date", pctText(m.return_ytd), trendClass(m.return_ytd)),
      tile("Volatility", plainPct(m.volatility_1y), ""),
      tile("Max drawdown", pctText(m.max_drawdown), "down"),
      tile("Below peak", pctText(m.current_drawdown), trendClass(m.current_drawdown))),
    sectionHead("Forecast range", "a teaching estimate"),
    h("section", { class: "card", style: "padding:14px 16px" },
      h("p", { class: "muted small", style: "margin:0 0 6px" }, item.forecast.method),
      ...bands.map((b) => h("div", { class: "fc-band" },
        h("span", {}, `${b.label} · ${b.horizon_days} days`),
        h("span", { class: "num" }, `${money(b.low, item.currency)} – ${money(b.high, item.currency)}`))),
      ...Object.entries(bt).filter(([, v]) => v).map(([label, v]) => h("p", { class: "small faint", style: "margin:10px 0 0" },
        `Backtest ${label}, ${fmtInt(v.windows)} windows: band held ${plainPct(v.actual_coverage, 0)} of the time (aim ${plainPct(v.target_coverage, 0)}). Flat guess error ${plainPct(v.flat_error)}, trend guess ${plainPct(v.trend_error)}.`))),
    sectionHead("What this shows you"),
    ...lessonCards(item.lessons),
  );
}

function renderUntracked(u) {
  const root = view();
  root.replaceChildren();
  const isFund = u.t === "mutual_fund";
  const id = (u.y || u.s).replace(/[^A-Za-z0-9_-]/g, "_");
  const snippet = isFund
    ? { id, name: u.n, market: u.m, type: "mutual_fund", scheme_code: u.s }
    : { id, name: u.n, market: u.m, type: u.t === "etf" ? "etf" : "stock", symbol: u.y };
  const text = JSON.stringify(snippet, null, 2);
  const copy = h("button", {
    type: "button",
    class: "back",
    style: "margin:10px 0 0",
    onclick: async () => {
      try { await navigator.clipboard.writeText(text); copy.textContent = "Copied"; }
      catch { copy.textContent = "Select and copy the text above"; }
    },
  }, "Copy snippet");

  root.append(
    backButton(state.detailFrom),
    h("section", { class: "card hero" },
      h("div", { class: "hero-top" },
        avatar(initials(u.n, u.s), u.s),
        h("div", {},
          h("h2", {}, u.n),
          h("div", { class: "faint small" }, `${u.s} · ${u.m} · ${isFund ? "mutual fund" : u.t}`))),
      h("div", { class: "hero-price num" }, money(u.p, u.c, isFund ? 4 : 2)),
      h("div", { class: "row-top" },
        isFund ? h("span", { class: "pill flat" }, "Latest NAV") : pill(u.d, "1D " + pctText(u.d)),
        h("span", { class: "hero-meta" }, `As of ${u.dt || "—"}${u.stale ? " · stale" : ""}`))),
    h("div", { class: "tiles" },
      tile("1 week", pctText(u.w), trendClass(u.w)),
      tile("1 month", pctText(u.mo), trendClass(u.mo)),
      tile("Year to date", pctText(u.ytd), trendClass(u.ytd)),
      tile("1 year", pctText(u.yr), trendClass(u.yr))),
    h("section", { class: "card note" },
      h("p", { style: "margin:0 0 8px;color:var(--text)" }, "Charts, forecasts and lessons are available for tracked holdings."),
      h("p", { style: "margin:0 0 8px" }, "To track this, add the snippet below to the list in config/watchlist.json, commit it, and run the update workflow once."),
      h("code", { style: "display:block;white-space:pre;overflow-x:auto;padding:12px;font-size:.78rem" }, text),
      copy),
  );
}

function lessonCards(lessons) {
  if (!lessons || !lessons.length) return [h("p", { class: "muted" }, "Not enough history for lessons yet.")];
  return lessons.map((l) => h("div", { class: "card lesson" }, h("h4", {}, l.title), h("p", {}, l.text)));
}

/* ---------- watch, learn, forecast views ---------- */

async function loadMany(items) {
  const results = await Promise.allSettled(items.map((i) => loadItem(i.id)));
  return items.map((meta, idx) => ({ meta, item: results[idx].status === "fulfilled" ? results[idx].value : null }));
}

async function renderWatch(token) {
  const root = view();
  root.replaceChildren(
    h("h1", { class: "h-title" }, "Watchlist"),
    h("p", { class: "h-sub" }, "Your tracked holdings, with charts, forecasts and lessons."),
    skeletons(3));
  const loaded = await loadMany(holdings());
  if (token !== state.token) return;
  const grid = h("div", { class: "grid-2" });
  const ready = loaded.filter((x) => x.item);
  ready.forEach(({ item }) => grid.append(trackedCard(item)));
  root.replaceChildren(
    h("h1", { class: "h-title" }, "Watchlist"),
    h("p", { class: "h-sub" }, `${ready.length} tracked ${ready.length === 1 ? "holding" : "holdings"}. Tap one for the full view.`));
  if (!ready.length) {
    root.append(h("div", { class: "card empty" }, "No holdings loaded yet. Check config/watchlist.json and the update workflow."));
  } else {
    root.append(grid);
  }
  const bench = await loadMany(benchmarks());
  if (token !== state.token) return;
  const benchReady = bench.filter((x) => x.item);
  if (benchReady.length) {
    root.append(sectionHead("Benchmarks", "for comparison"));
    const bgrid = h("div", { class: "grid-2" });
    benchReady.forEach(({ item }) => bgrid.append(trackedCard(item)));
    root.append(bgrid);
  }
}

async function renderLearn(token) {
  const root = view();
  root.replaceChildren(
    h("h1", { class: "h-title" }, "Learn"),
    h("p", { class: "h-sub" }, "Plain-English lessons built from each holding's own numbers. They explain, they do not advise."),
    skeletons(2));
  const loaded = await loadMany(holdings());
  if (token !== state.token) return;
  root.replaceChildren(
    h("h1", { class: "h-title" }, "Learn"),
    h("p", { class: "h-sub" }, "Plain-English lessons built from each holding's own numbers. They explain, they do not advise."));
  for (const { meta, item } of loaded) {
    root.append(sectionHead(meta.name));
    if (!item) { root.append(h("p", { class: "muted" }, "Data unavailable right now.")); continue; }
    root.append(...lessonCards(item.lessons));
  }
}

function scorecardBlock() {
  const sc = state.scorecard;
  if (!sc || !sc.overall || !sc.overall.graded) {
    return h("section", { class: "card", style: "padding:16px" },
      h("h3", { style: "margin:0 0 6px" }, "Scorecard"),
      h("p", { class: "muted", style: "margin:0" },
        "No forecasts have been graded yet. Each run stores the day's forecasts, and they are graded when their target dates pass. Check back in a few weeks."),
      sc && sc.pending ? h("p", { class: "faint small", style: "margin:8px 0 0" }, `${fmtInt(sc.pending)} forecasts pending.`) : null);
  }
  const o = sc.overall;
  return h("section", { class: "card", style: "padding:16px" },
    h("h3", { style: "margin:0 0 4px" }, "Scorecard"),
    h("p", { class: "muted small", style: "margin:0" }, `${fmtInt(o.graded)} graded forecasts`),
    h("div", { class: "score" },
      tile("Inside band", plainPct(o.inside_band_rate, 0)),
      tile("Aim", plainPct(sc.target_coverage, 0)),
      tile("Trend wins", plainPct(o.trend_beat_flat_rate, 0))),
    h("p", { class: "small faint", style: "margin:8px 0 0" },
      `Average error: flat guess ${plainPct(o.flat_error_avg)}, trend guess ${plainPct(o.trend_error_avg)}. If the band lands inside far less often than the aim, the bands are too narrow.`));
}

async function renderForecast(token) {
  const root = view();
  root.replaceChildren(
    h("h1", { class: "h-title" }, "Forecasts"),
    h("p", { class: "h-sub" }, "Estimates, not predictions. A band shows the range the past would have expected."),
    skeletons(2));
  const loaded = await loadMany(holdings().concat(benchmarks()));
  if (token !== state.token) return;
  root.replaceChildren(
    h("h1", { class: "h-title" }, "Forecasts"),
    h("p", { class: "h-sub" }, "Estimates, not predictions. A band shows the range the past would have expected."),
    scorecardBlock());
  for (const { meta, item } of loaded) {
    root.append(sectionHead(meta.name));
    if (!item) { root.append(h("p", { class: "muted" }, "Data unavailable right now.")); continue; }
    const bands = item.forecast.bands || [];
    root.append(h("section", { class: "card", style: "padding:14px 16px" },
      ...bands.map((b) => h("div", { class: "fc-band" },
        h("span", {}, `${b.label} · flat ${money(b.point, item.currency)}`),
        h("span", { class: "num" }, `${money(b.low, item.currency)} – ${money(b.high, item.currency)}`)))));
  }
}

/* ---------- navigation ---------- */

function render() {
  const token = ++state.token;
  const activeTab = state.view === "detail" ? state.detailFrom : state.view;
  for (const b of document.querySelectorAll(".dock button")) {
    const on = b.dataset.tab === activeTab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  }
  switch (state.view) {
    case "watch": renderWatch(token); break;
    case "learn": renderLearn(token); break;
    case "forecast": renderForecast(token); break;
    case "detail": break; // detail is rendered by openDetail
    default: renderMarkets();
  }
  window.scrollTo({ top: 0 });
}

function setupDock() {
  for (const b of document.querySelectorAll(".dock button")) {
    b.addEventListener("click", () => {
      state.view = b.dataset.tab;
      render();
    });
  }
}

function setStatus() {
  const parts = [];
  const stamp = (state.universe && state.universe.updated_at) || state.index.updated_at;
  if (stamp) {
    const d = new Date(stamp);
    parts.push("Updated " + (isNaN(d) ? stamp : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })));
  }
  if (state.universe) parts.push(fmtInt(state.universe.count) + " listings");
  document.getElementById("status").textContent = parts.join(" · ");
}

function showFatal(err) {
  view().replaceChildren(
    h("h1", { class: "h-title" }, "Markets"),
    h("div", { class: "banner" }, "Could not load data yet. The update workflow may not have run. Details: " + err.message));
}

async function init() {
  setupDock();
  try {
    state.index = await getJSON("index.json");
    for (const item of state.index.items) {
      if (item.symbol) state.trackedBySymbol.set(item.symbol, item.id);
    }
    const [universe, scorecard] = await Promise.all([
      getJSON("universe.json").catch(() => null),
      getJSON("scorecard.json").catch(() => null),
    ]);
    state.universe = universe;
    state.scorecard = scorecard;
    setStatus();
    render();
  } catch (err) {
    showFatal(err);
  }
  if (navigator.serviceWorker) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline support is optional */ });
  }
}

document.addEventListener("DOMContentLoaded", init);
