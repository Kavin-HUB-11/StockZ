"use strict";

/* ============================================================
   Trend Tracker — a beginner-friendly view of real market data.
   Every number is shown exactly as calculated. Each one gets a
   plain-English explanation. Renders with DOM APIs only (no innerHTML).
   ============================================================ */

const SVG_NS = "http://www.w3.org/2000/svg";
const RANGES = [["1 month", 21], ["3 months", 63], ["1 year", 252], ["2 years", Infinity]];
const SORTS = [["name", "A–Z"], ["d", "Today"], ["w", "Week"], ["mo", "Month"], ["ytd", "This year"]];
const MARKET_CHIPS = [["ALL", "Everything"], ["US", "US stocks"], ["IN", "India stocks"], ["FUNDS", "Mutual funds"]];
const PALETTE = ["#7dd3fc", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#f0abfc", "#67e8f9", "#bef264"];
const PAGE = 60;

/* Plain-English terms. Used by the Learn tab and by the "What's this?" notes. */
const TERMS = [
  ["Stock", "A small piece of ownership in one company. Its price moves as people's expectations of that company change."],
  ["ETF", "Exchange-traded fund. A basket of many stocks or bonds that you can buy and sell on the stock exchange, just like a single stock."],
  ["Mutual fund", "Money pooled from many investors and managed by professionals. In India you buy and sell units at the fund's NAV."],
  ["NAV", "Net Asset Value. The price of one unit of a mutual fund, worked out once a day after the market closes. It is not updated during the day."],
  ["Index", "A basket of companies that tracks part of the market, such as the Nifty 50 (India) or the S&P 500 (US). It shows the overall mood of that market."],
  ["Benchmark", "A market index used as a yardstick. Comparing an investment with its benchmark shows whether it did better or worse than the market."],
  ["Return", "How much the price changed, in percent. A price that goes from 100 to 110 has returned +10%."],
  ["Volatility", "How much a price jumps up and down. Higher volatility means bigger swings in both directions. It is not the same as a loss."],
  ["Biggest fall (drawdown)", "The largest drop from a previous high. A stock that falls 50% needs a 100% gain just to get back to where it was."],
  ["Moving average", "The average of the last N closing prices, such as the 50-day or 200-day average. It smooths out daily noise so the overall direction is easier to see."],
  ["Moves with the market (correlation)", "How closely an investment's moves follow its benchmark. 1 means they move together, 0 means they move unrelated, and negative numbers mean they move in opposite directions."],
  ["Diversification", "Spreading money across different investments so that one bad investment matters less to your total."],
  ["Likely range", "A band the price would often stay inside if its recent bumpiness continues. It is not a prediction of where the price will go."],
  ["Backtest", "Checking how a method would have done on past data. Past results do not guarantee future results."],
  ["Track record", "How often the app's past likely ranges actually contained the real price. It shows how far the method can be trusted."],
  ["Risk", "The chance of losing money or getting less than you hoped for. Investments with higher possible rewards usually have higher risk."],
  ["Time horizon", "How long you plan to keep your money invested. A short horizon makes big swings harder to ride out."],
  ["Past performance", "What happened before. It does not tell you what will happen next, which is why this app never predicts prices."],
];

// Words most useful for each kind of listing, shown on the Learn page for saved items.
const TERMS_BY_TYPE = {
  stock: ["Stock", "Return", "Volatility", "Biggest fall (drawdown)", "Diversification", "Risk"],
  etf: ["ETF", "Index", "Benchmark", "Diversification", "Return", "Risk"],
  index: ["Index", "Benchmark", "Return", "Volatility", "Moves with the market (correlation)"],
  mutual_fund: ["Mutual fund", "NAV", "Diversification", "Time horizon", "Risk", "Return"],
};

const state = {
  index: null,
  universe: null,
  scorecard: null,
  items: new Map(),
  trackedBySymbol: new Map(),
  token: 0,
  wishes: [],
  view: "markets",
  detailFrom: "markets",
  query: "",
  market: "ALL",
  sort: "name",
  limit: PAGE,
  resultsEl: null,
  learnFilter: "",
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

/* ---------- plain-English formatting ---------- */

// "▲ 1.23%" or "▼ 0.45%". The arrow and sign mean the direction is not shown by colour alone.
function changeText(v, digits = 2) {
  if (!isNum(v)) return "No data";
  const s = Math.abs(v * 100).toFixed(digits) + "%";
  if (v === 0) return "No change";
  return (v > 0 ? "▲ " : "▼ ") + s;
}

// Words for a change: "Went up 1.23%" or "Went down 0.45%".
function changeWords(v, digits = 1) {
  if (!isNum(v)) return "no data yet";
  if (v === 0) return "no change";
  return (v > 0 ? "went up " : "went down ") + Math.abs(v * 100).toFixed(digits) + "%";
}

function pct(v, digits = 1) {
  return isNum(v) ? (v * 100).toFixed(digits) + "%" : "No data";
}

function trendClass(v) {
  if (!isNum(v) || v === 0) return "flat";
  return v > 0 ? "up" : "down";
}

function money(v, currency, digits = 2) {
  if (!isNum(v)) return "No data";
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

function dateWords(iso) {
  if (!iso) return "unknown date";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function pill(v, label) {
  return h("span", { class: "pill " + trendClass(v) }, label ?? changeText(v));
}

// Search rows use short keys (t, m); watchlist items use full keys (type, market).
function kindOf(row) { return row.t || row.type; }
function marketOf(row) { return row.m || row.market; }

function typeWords(row) {
  switch (kindOf(row)) {
    case "etf": return "ETF · a basket of companies that trades like a stock";
    case "mutual_fund": return "Mutual fund · pooled money run by professionals";
    case "index": return "Market index · a basket that tracks the market";
    default: return "Company share";
  }
}

function typeTag(row) {
  switch (kindOf(row)) {
    case "etf": return "ETF";
    case "mutual_fund": return "Fund";
    case "index": return "Index";
    default: return marketOf(row) === "IN" ? "India" : "US";
  }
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
  return h("div", {
    class: "avatar",
    style: `background: linear-gradient(135deg, ${colorFor(seed)}, #a78bfa);`,
    "aria-hidden": "true",
  }, label.toUpperCase());
}

/* ---------- plain explanations for each number ---------- */

function bumpinessWords(vol) {
  if (!isNum(vol)) return { label: "Not enough history", note: "There are not enough past prices to measure this yet." };
  if (vol < 0.15) return { label: "Steady", note: "Its price has usually moved only a little from day to day." };
  if (vol < 0.30) return { label: "Moderate", note: "Its price has had normal ups and downs. Expect noticeable moves." };
  return { label: "Large swings", note: "Its price has jumped around a lot. The value of your money can change quickly." };
}

function togetherWords(corr) {
  if (!isNum(corr)) return "Not enough history to compare";
  if (corr >= 0.7) return "Moves closely with the benchmark";
  if (corr >= 0.3) return "Moves partly with the benchmark";
  return "Mostly moves on its own";
}

function fallWords(dd) {
  if (!isNum(dd) || dd >= -0.005) return "At or very close to its highest price in the period.";
  return `Currently ${pct(-dd)} below its highest price. To get back there, it needs to rise ${pct(1 / (1 + dd) - 1)}.`;
}

function maxFallWords(mdd) {
  if (!isNum(mdd)) return "Not enough history yet.";
  return `Its biggest drop from a previous high, over the last two years, was ${pct(-mdd)}.`;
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

/* ---------- wishlist (saved on this device only) ---------- */

const WISH_STORAGE_KEY = "tt-wishlist-v1";

function loadWishlist() {
  try {
    const parsed = JSON.parse(localStorage.getItem(WISH_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((w) => w && typeof w.k === "string") : [];
  } catch {
    return [];
  }
}

function saveWishlist() {
  try {
    localStorage.setItem(WISH_STORAGE_KEY, JSON.stringify(state.wishes));
  } catch {
    // Storage is blocked: the list still works for this visit.
  }
}

// An entry is {k, n, m, t}: k is the Yahoo symbol (stocks) or AMFI code (funds), matching across views.
function entryForRow(u) {
  return { k: u.y || u.s, n: u.n, m: u.m, t: u.t };
}

function entryForItem(item) {
  return { k: item.symbol || item.id, n: item.name, m: item.market, t: item.type };
}

function isWished(k) {
  return state.wishes.some((w) => w.k === k);
}

function toggleWish(entry) {
  if (isWished(entry.k)) {
    state.wishes = state.wishes.filter((w) => w.k !== entry.k);
  } else {
    state.wishes = [...state.wishes, { k: entry.k, n: entry.n, m: entry.m, t: entry.t }];
  }
  saveWishlist();
}

function starButton(entry) {
  const btn = h("button", { type: "button", class: "star" });
  const paint = () => {
    const on = isWished(entry.k);
    btn.className = "star" + (on ? " on" : "");
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", (on ? "Remove " : "Save ") + entry.n + (on ? " from wishlist" : " to wishlist"));
    btn.setAttribute("title", on ? "In your wishlist" : "Save to wishlist");
    btn.textContent = on ? "★" : "☆";
  };
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleWish(entry);
    paint();
  });
  paint();
  return btn;
}

function wishButton(entry) {
  const btn = h("button", { type: "button", class: "wish-btn" });
  const paint = () => {
    const on = isWished(entry.k);
    btn.className = "wish-btn" + (on ? " on" : "");
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "★ In your wishlist (tap to remove)" : "☆ Save to wishlist";
  };
  btn.addEventListener("click", () => {
    toggleWish(entry);
    paint();
  });
  paint();
  return btn;
}

/* ---------- charts ---------- */

function sparkline(rows, height = 56) {
  const closes = rows.map((r) => r.c).filter(isNum);
  if (closes.length < 2) return h("div", { class: "faint small" }, "Chart not ready yet");
  const W = 300, H = 100;
  const lo = Math.min(...closes), hi = Math.max(...closes);
  const span = hi - lo || 1;
  const n = rows.length;
  const x = (i) => (i / (n - 1)) * W;
  const y = (v) => H - 6 - ((v - lo) / span) * (H - 12);
  let d = "", first = null, last = null;
  rows.forEach((r, i) => {
    if (!isNum(r.c)) return;
    if (first === null) first = i;
    last = i;
    d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(r.c).toFixed(1);
  });
  const color = closes[closes.length - 1] >= closes[0] ? "#34d399" : "#fb7185";
  const id = "sp" + (++state.gid);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  const defs = svgEl("defs");
  const grad = svgEl("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl("stop", { offset: "0%", "stop-color": color, "stop-opacity": 0.28 }),
              svgEl("stop", { offset: "100%", "stop-color": color, "stop-opacity": 0 }));
  defs.append(grad);
  svg.append(defs,
    svgEl("path", { d: d + ` L${x(last).toFixed(1)} ${H} L${x(first).toFixed(1)} ${H} Z`, fill: `url(#${id})` }),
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
  const color = rows[lastIdx].c >= rows[firstIdx].c ? "#34d399" : "#fb7185";
  const line = pathFor("c");
  const area = `${line} L${x(lastIdx).toFixed(1)} ${H - PB} L${x(firstIdx).toFixed(1)} ${H - PB} Z`;

  const id = "ca" + (++state.gid);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Price over time" });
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
    svgEl("path", { d: line, fill: "none", stroke: color, "stroke-width": 2.4, "stroke-linejoin": "round", "stroke-linecap": "round" }));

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
    let idx = Math.max(0, Math.min(n - 1, Math.round(((px - PL) / (W - PL - PR)) * (n - 1))));
    let j = idx;
    while (j >= 0 && !(rows[j] && isNum(rows[j].c))) j--;
    if (j < 0) return;
    const r = rows[j];
    cross.setAttribute("x1", x(j)); cross.setAttribute("x2", x(j)); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x(j)); dot.setAttribute("cy", y(r.c)); dot.setAttribute("visibility", "visible");
    tip.textContent = `${dateWords(r.d)}: ${money(r.c, currency)}`;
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

/* ---------- row and card components ---------- */

function universeRow(u) {
  const isFund = kindOf(u) === "mutual_fund";
  const inWatchlist = trackedIdFor(u) !== null;
  const main = h("button", { type: "button", class: "row", onclick: () => openUniverse(u) },
    avatar(initials(u.n, u.s), u.s),
    h("div", { class: "row-main" },
      h("div", { class: "row-top" },
        h("span", { class: "sym" }, u.s),
        h("span", { class: "tag", title: typeWords(u) }, typeTag(u)),
        inWatchlist ? h("span", { class: "tag track" }, "Charted") : null),
      h("div", { class: "name" }, u.n)),
    h("div", { class: "row-right" },
      h("div", { class: "price" }, money(u.p, u.c, isFund ? 4 : 2)),
      isFund
        ? h("span", { class: "pill flat", title: "Price per unit, updated once a day" }, u.dt ? "Price on " + dateWords(u.dt) : "Price per unit")
        : pill(u.d, "Today " + changeText(u.d))));
  return h("div", { class: "rowline" }, main, starButton(entryForRow(u)));
}

// Very cheap or thinly traded stocks, and moves over 50%, are often noise or data errors.
// They are left out of "Biggest moves" so a beginner is not misled. They can still be searched.
const MOVER_MIN_PRICE = { US: 5, IN: 50 };
const MOVER_MAX_MOVE = 0.5;

function isMoverCandidate(r) {
  if (r.t === "mutual_fund" || !isNum(r.d) || !isNum(r.p)) return false;
  const floor = MOVER_MIN_PRICE[r.m] ?? 5;
  return r.p >= floor && Math.abs(r.d) <= MOVER_MAX_MOVE;
}

function moverRow(u) {
  return h("button", { type: "button", class: "mover-row", onclick: () => openUniverse(u) },
    h("b", {}, u.s), pill(u.d));
}

function watchCard(item) {
  const m = item.metrics;
  return h("button", { type: "button", class: "card tcard", onclick: () => openDetail(item.id, state.view) },
    h("div", { class: "tcard-head" },
      h("div", {},
        h("div", { class: "tcard-name" }, item.name),
        h("div", { class: "faint small" }, `${item.symbol || item.id} · ${item.market === "US" ? "US" : "India"}`)),
      h("div", { style: "text-align:right" },
        h("div", { class: "price num" }, money(item.last_price, item.currency)),
        pill(item.day_change, "Today " + changeText(item.day_change)))),
    sparkline(item.history.slice(-63)),
    h("div", { class: "stats3" },
      statCell("Last month", changeText(m.return_1m, 1), trendClass(m.return_1m)),
      statCell("This year", changeText(m.return_ytd, 1), trendClass(m.return_ytd)),
      statCell("How bumpy", bumpinessWords(m.volatility_1y).label, "")));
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

function callout(title, ...body) {
  return h("section", { class: "callout" }, h("h3", {}, title), ...body);
}

function skeletons(n = 5) {
  return h("div", { class: "list" }, ...Array.from({ length: n }, () => h("div", { class: "skeleton" })));
}

function lessonCards(lessons) {
  if (!lessons || !lessons.length) return [h("p", { class: "muted" }, "Not enough price history yet to explain this stock.")];
  return lessons.map((l) => h("div", { class: "card lesson" }, h("h4", {}, l.title), h("p", {}, l.text)));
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
    if (score > 0) hits.push({ row, score, charted: trackedIdFor(row) ? 1 : 0 });
  }
  hits.sort((a, b) => b.score - a.score || b.charted - a.charted || a.row.n.length - b.row.n.length);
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
  if (state.sort === "name") return [...rows].sort((a, b) => a.n.localeCompare(b.n));
  const key = SORT_KEYS[state.sort];
  return [...rows].sort((a, b) => {
    const va = isNum(a[key]) ? a[key] : -Infinity;
    const vb = isNum(b[key]) ? b[key] : -Infinity;
    return vb - va;
  });
}

/* ---------- search view ---------- */

function renderMarkets() {
  const root = view();
  root.replaceChildren();
  if (!state.universe) {
    root.append(
      h("h1", { class: "h-title" }, "Search"),
      callout("The full search list is not ready yet",
        h("p", {}, "It is built automatically once a day. You can still use the Watchlist tab, which has the full charts for the stocks and funds we follow.")));
    return;
  }

  const input = h("input", {
    type: "search",
    id: "q",
    placeholder: "Type a company or fund name, e.g. Apple or Parag Parikh",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
    "aria-label": "Search for a company or fund",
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

  const chips = h("div", { class: "chips", role: "group", "aria-label": "Show" },
    ...MARKET_CHIPS.map(([key, label]) => h("button", {
      type: "button",
      class: "chip",
      "aria-pressed": state.market === key ? "true" : "false",
      onclick: () => { state.market = key; state.limit = PAGE; renderMarkets(); },
    }, label)));

  const sortBar = h("div", { class: "sortbar" },
    h("span", { class: "faint small" }, state.query ? "Closest match first" : "Sort by"),
    h("div", { class: "seg", role: "group", "aria-label": "Sort" },
      ...SORTS.map(([key, label]) => h("button", {
        type: "button",
        "aria-pressed": state.sort === key ? "true" : "false",
        onclick: () => { state.sort = key; renderMarkets(); },
      }, label))));

  state.resultsEl = h("div", { id: "results" });

  root.append(
    h("h1", { class: "h-title" }, "Search"),
    h("p", { class: "h-sub" }, `Find any listed company, ETF or mutual fund in India and the US: ${fmtInt(state.universe.rows.length)} in total.`),
    h("details", { class: "intro" },
      h("summary", {}, "New here? Read this first"),
      h("ol", {},
        h("li", {}, "Type a name, such as Apple or Reliance. You can also type a stock symbol like AAPL."),
        h("li", {}, "Tap a result to see its price, how it has moved, and a plain explanation."),
        h("li", {}, "Results marked ‘Charted’ have a full chart, lessons and a likely range."),
        h("li", {}, "The prices shown are from the last update, not live. Nothing here is advice to buy or sell.")),
      h("p", { class: "faint small" }, "Words like ‘NAV’ or ‘volatility’ are explained in the Learn tab.")),
    wrap,
    chips,
    sortBar,
    state.resultsEl);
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
      el.append(h("div", { class: "empty" },
        `Nothing matches “${state.query}”. Try a shorter word, the company name, or the stock symbol.`));
      return;
    }
    el.append(sectionHead("Matches", `${fmtInt(hits.length)} found`));
    el.append(h("div", { class: "list" }, ...hits.slice(0, state.limit).map(universeRow)));
    if (hits.length > state.limit) el.append(moreButton(hits.length));
    return;
  }

  if (state.market !== "FUNDS") {
    const movers = rows.filter(isMoverCandidate);
    const up = movers.filter((r) => r.d > 0).sort((a, b) => b.d - a.d).slice(0, 5);
    const down = movers.filter((r) => r.d < 0).sort((a, b) => a.d - b.d).slice(0, 5);
    if (up.length || down.length) {
      el.append(sectionHead("Biggest moves today", "Not recommendations"));
      el.append(h("p", { class: "faint small", style: "margin:0 0 8px" },
        "Stocks under $5 (or ₹50 in India) and moves over 50% are left out here, because they are often noisy or wrong. You can still search for them."));
      el.append(h("div", { class: "movers" },
        h("div", { class: "card mover" }, h("h3", {}, "Went up most"), ...up.map(moverRow)),
        h("div", { class: "card mover" }, h("h3", {}, "Went down most"), ...down.map(moverRow))));
    }
  }

  const ordered = sortRows(rows);
  el.append(sectionHead("All listings", `${fmtInt(ordered.length)} shown in this list`));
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

function backButton(to, label = "Back") {
  return h("button", { type: "button", class: "back", onclick: () => { state.view = to; render(); } }, "← " + label);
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
      callout("This could not be loaded", h("p", {}, "Please try again later. Details: " + err.message)));
  }
}

function keyNumber(label, value, explanation, cls = "") {
  return h("div", { class: "keynum" },
    h("div", { class: "keynum-top" }, h("span", {}, label), h("b", { class: cls }, value)),
    h("p", { class: "faint small" }, explanation));
}

function renderDetail(item) {
  const root = view();
  root.replaceChildren();
  const m = item.metrics;
  const sym = item.symbol || item.id;
  const bump = bumpinessWords(m.volatility_1y);
  let days = 63;
  const chartHost = h("div");
  const rangeBar = h("div", { class: "range", role: "group", "aria-label": "Time period for the chart" },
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
    wishButton(entryForItem(item)),
    h("section", { class: "card hero" },
      h("div", { class: "hero-top" },
        avatar(initials(item.name, sym), sym),
        h("div", {},
          h("h2", {}, item.name),
          h("div", { class: "faint small" }, `${sym} · ${item.market === "US" ? "US" : "India"}`))),
      h("p", { class: "hero-type" }, typeWords(item)),
      h("div", { class: "hero-price num" }, money(item.last_price, item.currency)),
      h("div", { class: "row-top" },
        pill(item.day_change, changeWords(item.day_change) === "no change" ? "No change today" : "Today it " + changeWords(item.day_change))),
      h("p", { class: "hero-meta" },
        `Price as of ${dateWords(item.last_date)}. Updated once a day, so it is not live.`,
        item.stale ? " The latest update failed, so this may be old." : "")),
    callout("What this means in one line",
      h("p", {}, `Over the last month it ${changeWords(m.return_1m)}. Over this year so far it ${changeWords(m.return_ytd)}. Its price has been ${bump.label.toLowerCase()} recently.`)),
    h("section", { class: "card", style: "padding:14px" },
      h("h2", { class: "chart-title" }, "Price over time"),
      rangeBar, chartHost,
      h("div", { class: "legend" },
        h("span", {}, h("i", { style: "background:#7dd3fc" }), "Price"),
        h("span", {}, h("i", { style: "background:#fbbf24" }), "Average of the last 50 days (smoother trend)"),
        h("span", {}, h("i", { style: "background:#c084fc" }), "Average of the last 200 days"))),
    sectionHead("Key numbers", "with plain explanations"),
    h("section", { class: "card keynums" },
      keyNumber("Last month", changeText(m.return_1m, 1), "How much the price changed over about one month of trading.", trendClass(m.return_1m)),
      keyNumber("This year so far", changeText(m.return_ytd, 1), "How much the price changed since the last trading day of last year.", trendClass(m.return_ytd)),
      keyNumber("Over one year", changeText(m.return_1y, 1), "How much the price changed over the last year.", trendClass(m.return_1y)),
      keyNumber("How bumpy", `${bump.label}`, `${bump.note} Measured as ${pct(m.volatility_1y)} a year.`),
      keyNumber("Biggest fall", isNum(m.max_drawdown) ? pct(-m.max_drawdown) : "No data", maxFallWords(m.max_drawdown), "down"),
      keyNumber("Below its peak now", isNum(m.current_drawdown) ? pct(-m.current_drawdown) : "No data", fallWords(m.current_drawdown)),
      keyNumber("Moves with the market", isNum(m.correlation_1y) ? m.correlation_1y.toFixed(2) : "No data",
        `${togetherWords(m.correlation_1y)}. The benchmark is a market index used for comparison.`)),
    sectionHead("Likely range", "not a prediction"),
    callout("How to read this range",
      h("p", {}, "The app looks at how bumpy the price has been and marks a band it would often stay inside. The band only shows what is typical. It cannot tell you where the price is going."),
      ...bands.map((b) => h("p", { class: "range-line" },
        h("b", {}, `${b.label === "1M" ? "Next month" : "Next 3 months"}: `),
        `${money(b.low, item.currency)} to ${money(b.high, item.currency)}`)),
      ...Object.entries(bt).filter(([, v]) => v).map(([label, v]) => h("p", { class: "faint small" },
        `How accurate was this for ${label === "1M" ? "one month" : "three months"}? Over ${fmtInt(v.windows)} past periods, the real price landed inside the band ${pct(v.actual_coverage, 0)} of the time. We aim for ${pct(v.target_coverage, 0)}.`))),
    sectionHead("What to learn from this", "built from its own numbers"),
    ...lessonCards(item.lessons),
    h("p", { class: "faint small center" }, "Unfamiliar word? See the Learn tab for plain definitions."));
}

function renderUntracked(u) {
  const root = view();
  root.replaceChildren();
  const isFund = kindOf(u) === "mutual_fund";
  root.append(
    backButton(state.detailFrom),
    wishButton(entryForRow(u)),
    h("section", { class: "card hero" },
      h("div", { class: "hero-top" },
        avatar(initials(u.n, u.s), u.s),
        h("div", {},
          h("h2", {}, u.n),
          h("div", { class: "faint small" }, `${u.s} · ${u.m === "US" ? "US" : "India"}`))),
      h("p", { class: "hero-type" }, typeWords(u)),
      h("div", { class: "hero-price num" }, money(u.p, u.c, isFund ? 4 : 2)),
      h("div", { class: "row-top" },
        isFund
          ? h("span", { class: "pill flat" }, "Price per unit (NAV)")
          : pill(u.d, "Today " + changeText(u.d))),
      h("p", { class: "hero-meta" }, `Price as of ${dateWords(u.dt)}. Updated once a day, so it is not live.`)),
    h("section", { class: "card keynums" },
      keyNumber("Last week", changeText(u.w, 1), "How much the price changed over about one week.", trendClass(u.w)),
      keyNumber("Last month", changeText(u.mo, 1), "How much the price changed over about one month.", trendClass(u.mo)),
      keyNumber("This year so far", changeText(u.ytd, 1), "How much the price changed since the last trading day of last year.", trendClass(u.ytd)),
      keyNumber("Over one year", changeText(u.yr, 1), "How much the price changed over the last year.", trendClass(u.yr))),
    isFund
      ? callout("About this fund's price",
          h("p", {}, "Mutual fund prices (NAVs) are worked out once a day after the market closes. Short-term moves are not shown for this fund, only its latest price."))
      : callout("Charts and lessons",
          h("p", {}, "This listing has the recent numbers above, but no full chart, likely range or lessons yet. Those are prepared for the stocks and funds we follow closely. Use the Watchlist tab to see them.")));
}

/* ---------- watchlist, learn and outlook views ---------- */

async function loadMany(items) {
  const results = await Promise.allSettled(items.map((i) => loadItem(i.id)));
  return items.map((meta, idx) => ({ meta, item: results[idx].status === "fulfilled" ? results[idx].value : null }));
}

function pageHead(title, sub) {
  return [h("h1", { class: "h-title" }, title), h("p", { class: "h-sub" }, sub)];
}

function wishRowFor(entry) {
  if (!state.universe) return null;
  return state.universe.rows.find((r) => (r.y || r.s) === entry.k) || null;
}

function wishCard(entry) {
  const row = wishRowFor(entry);
  const charted = state.trackedBySymbol.has(entry.k);
  const isFund = entry.t === "mutual_fund";
  const openIt = () => {
    if (charted) openDetail(state.trackedBySymbol.get(entry.k), "watch");
    else if (row) openUniverse(row);
  };
  const tagText = entry.t === "etf" ? "ETF" : isFund ? "Fund" : entry.t === "index" ? "Index" : entry.m === "IN" ? "India" : "US";
  return h("div", { class: "card wishcard" },
    h("button", { type: "button", class: "wish-open", onclick: openIt },
      h("div", { class: "row-top" },
        h("span", { class: "sym" }, row ? row.s : entry.k),
        h("span", { class: "tag" }, tagText),
        charted ? h("span", { class: "tag track" }, "Charted") : null),
      h("div", { class: "name" }, entry.n),
      h("div", { class: "wish-stats" },
        h("span", { class: "num price" }, row ? money(row.p, row.c, isFund ? 4 : 2) : "No data yet"),
        row && !isFund ? pill(row.d, "Today " + changeText(row.d)) : null,
        row && !isFund ? pill(row.mo, "Month " + changeText(row.mo)) : null)),
    h("button", {
      type: "button",
      class: "wish-remove",
      "aria-label": `Remove ${entry.n} from wishlist`,
      onclick: () => { toggleWish(entry); render(); },
    }, "Remove"));
}

async function renderWatch(token) {
  const root = view();
  const intro = pageHead("Wishlist", "Stocks and funds you have saved. Saved on this device only.");
  root.replaceChildren(...intro, skeletons(2));
  const featured = await loadMany(holdings());
  if (token !== state.token) return;
  const bench = await loadMany(benchmarks());
  if (token !== state.token) return;

  const content = [sectionHead("Your wishlist", state.wishes.length ? `${state.wishes.length} saved` : "")];
  if (!state.wishes.length) {
    content.push(callout("Your wishlist is empty",
      h("p", {}, "In Search, tap ☆ next to any stock or fund to save it here. The Learn tab then shows lessons and key words for what you saved.")));
  } else {
    content.push(h("div", { class: "list" }, ...state.wishes.map((w) => wishCard(w))));
  }

  const ready = featured.filter((x) => x.item);
  if (ready.length) {
    content.push(sectionHead("Charted by the app", "full charts and lessons"),
      h("div", { class: "grid-2" }, ...ready.map(({ item }) => watchCard(item))));
  }
  const benchReady = bench.filter((x) => x.item);
  if (benchReady.length) {
    content.push(sectionHead("Market comparisons", "benchmarks"),
      h("p", { class: "faint small" }, "A benchmark is a market index. It shows how the wider market did, so you can compare."),
      h("div", { class: "grid-2" }, ...benchReady.map(({ item }) => watchCard(item))));
  }
  root.replaceChildren(...intro, ...content);
}

function glossaryList(filter) {
  const q = filter.trim().toLowerCase();
  const items = TERMS.filter(([term, def]) => !q || term.toLowerCase().includes(q) || def.toLowerCase().includes(q));
  if (!items.length) return h("div", { class: "empty" }, `No word matches “${filter}”.`);
  return h("dl", { class: "glossary" }, ...items.flatMap(([term, def]) => [
    h("dt", {}, term),
    h("dd", {}, def),
  ]));
}

function wishLesson(entry, item) {
  const row = wishRowFor(entry);
  const parts = [h("section", { class: "card hero", style: "margin-top:14px" },
    h("h2", {}, entry.n),
    h("p", { class: "hero-type" }, typeWords(entry)))];
  if (item) {
    parts.push(...lessonCards(item.lessons));
  } else if (row) {
    parts.push(callout("What we know so far",
      h("p", {}, `Over the last month it ${changeWords(row.mo)}. This year so far it ${changeWords(row.ytd)}.`),
      h("p", {}, "Full charts and lessons are prepared only for the holdings the app follows closely. This one is saved, so its recent moves are shown here.")));
  } else {
    parts.push(callout("No price data yet", h("p", {}, "This saved item has no recent price data in the latest update.")));
  }
  const terms = (TERMS_BY_TYPE[entry.t] || [])
    .map((name) => TERMS.find(([term]) => term === name))
    .filter(Boolean);
  if (terms.length) {
    parts.push(h("section", { class: "card", style: "padding:14px 16px;margin-top:8px" },
      h("h4", { style: "margin:0 0 4px" }, "Words to know for this"),
      h("dl", { class: "glossary" }, ...terms.flatMap(([term, def]) => [h("dt", {}, term), h("dd", {}, def)]))));
  }
  return parts;
}

async function renderLearnPage(token) {
  const root = view();
  const wished = state.wishes;
  const charted = wished.filter((w) => state.trackedBySymbol.has(w.k));
  const results = await Promise.allSettled(charted.map((w) => loadItem(state.trackedBySymbol.get(w.k))));
  if (token !== state.token) return;
  const chartedItems = new Map(charted.map((w, i) => [w.k, results[i].status === "fulfilled" ? results[i].value : null]));

  const content = [];
  if (!wished.length) {
    content.push(callout("Your lessons will appear here",
      h("p", {}, "Save a stock or fund from Search with the ☆ button. This page then shows lessons and key words for what you saved. Until then, here are the basic words.")));
  } else {
    content.push(sectionHead("For your wishlist", `${wished.length} saved`));
    for (const w of wished) content.push(...wishLesson(w, chartedItems.get(w.k)));
  }

  content.push(sectionHead("Basic words", "all of them"));
  content.push(h("div", { class: "search", style: "margin-top:4px" },
    h("input", {
      type: "search",
      placeholder: "Search the words, e.g. NAV or volatility",
      "aria-label": "Search definitions",
      value: state.learnFilter,
      oninput: (ev) => {
        state.learnFilter = ev.target.value;
        const old = document.getElementById("gloss");
        if (old) old.replaceWith(glossaryList(state.learnFilter));
      },
    })));
  content.push(h("div", { id: "gloss" }, glossaryList(state.learnFilter)));

  root.replaceChildren(
    ...pageHead("Learn", "Plain explanations for what you save, and the words you will see in this app."),
    callout("Three things to remember",
      h("p", {}, "1. Past prices do not tell you what will happen next."),
      h("p", {}, "2. A bigger possible reward usually comes with bigger risk."),
      h("p", {}, "3. This app shows information only. It is not advice to buy, sell or hold anything. For decisions about your money, speak to a qualified adviser.")),
    ...content);
}

async function renderOutlook(token) {
  const root = view();
  root.replaceChildren(...pageHead("Outlook", "Likely ranges and how accurate they have been. These are not predictions."), skeletons(2));
  const loaded = await loadMany(holdings().concat(benchmarks()));
  if (token !== state.token) return;
  const content = [
    callout("Read this first",
      h("p", {}, "No app can know where a price will go. What this page shows is how far a price has typically moved, and how accurate that estimate was in the past."),
      h("p", {}, "‘Flat guess’ means assuming tomorrow's price equals today's. ‘Trend guess’ assumes the recent direction carries on for a while. The app compares them so you can see which has been more accurate.")),
    scorecardBlock(),
  ];
  for (const { meta, item } of loaded) {
    content.push(sectionHead(meta.name));
    if (!item) { content.push(h("p", { class: "muted" }, "Data is not available right now.")); continue; }
    const bands = item.forecast.bands || [];
    content.push(h("section", { class: "card", style: "padding:14px 16px" },
      ...bands.map((b) => h("div", { class: "fc-band" },
        h("span", {}, b.label === "1M" ? "Next month (typical range)" : "Next 3 months (typical range)"),
        h("span", { class: "num" }, `${money(b.low, item.currency)} to ${money(b.high, item.currency)}`)))));
  }
  root.replaceChildren(...pageHead("Outlook", "Likely ranges and how accurate they have been. These are not predictions."), ...content);
}

function scorecardBlock() {
  const sc = state.scorecard;
  if (!sc || !sc.overall || !sc.overall.graded) {
    return h("section", { class: "card", style: "padding:16px" },
      h("h3", { style: "margin:0 0 6px" }, "Track record"),
      h("p", { class: "muted", style: "margin:0" },
        "The app checks its past likely ranges against what really happened. This check starts once enough time has passed, so there is no track record yet."),
      sc && sc.pending ? h("p", { class: "faint small", style: "margin:8px 0 0" }, `${fmtInt(sc.pending)} ranges are waiting for their dates to pass.`) : null);
  }
  const o = sc.overall;
  return h("section", { class: "card", style: "padding:16px" },
    h("h3", { style: "margin:0 0 4px" }, "Track record"),
    h("p", { class: "muted small", style: "margin:0" }, `Based on ${fmtInt(o.graded)} past ranges that have been checked.`),
    h("div", { class: "score" },
      tile("Hit the range", pct(o.inside_band_rate, 0)),
      tile("Aim for", pct(sc.target_coverage, 0)),
      tile("Trend guess was closer", pct(o.trend_beat_flat_rate, 0))),
    h("p", { class: "small faint", style: "margin:8px 0 0" },
      `On average, the flat guess was off by ${pct(o.flat_error_avg)} and the trend guess by ${pct(o.trend_error_avg)}. If ‘Hit the range’ is far below ‘Aim for’, the ranges are too narrow and should be treated with more caution.`));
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
    case "learn": renderLearnPage(token); break;
    case "forecast": renderOutlook(token); break;
    case "detail": break;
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
    if (!isNaN(d)) {
      parts.push("Last updated " + d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
    }
  }
  if (state.universe) parts.push(fmtInt(state.universe.count) + " listings");
  document.getElementById("status").textContent = parts.join(" · ");
}

function showFatal(err) {
  view().replaceChildren(
    h("h1", { class: "h-title" }, "Search"),
    callout("The data is not ready yet", h("p", {}, "The app updates itself once a day, and the latest update has not finished. Please check back later. Technical details: " + err.message)));
}

async function init() {
  setupDock();
  state.wishes = loadWishlist();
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
