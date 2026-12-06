"use strict";

const SVG_NS = "http://www.w3.org/2000/svg";
const RANGES = [["1M", 21], ["3M", 63], ["1Y", 252], ["2Y", Infinity]];
const SORTS = [["name", "Name"], ["day", "Day"], ["1m", "1M"], ["ytd", "YTD"]];

const state = {
  index: null,
  scorecard: null,
  items: new Map(), // id -> Promise<item JSON>
  tab: "watch",
  sort: "name",
};

/* ---------- small helpers ---------- */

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

function fmtSignedPct(v, digits = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const s = (v * 100).toFixed(digits) + "%";
  return v > 0 ? "+" + s : s;
}

function fmtPct(v, digits = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return (v * 100).toFixed(digits) + "%";
}

function fmtPrice(v, currency) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const locale = currency === "INR" ? "en-IN" : "en-US";
  return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(v);
}

function signClass(v) {
  if (v === null || v === undefined) return "";
  return v > 0 ? "up" : v < 0 ? "down" : "";
}

function pctSpan(label, v) {
  return h("span", { class: signClass(v) }, `${label} ${fmtSignedPct(v)}`);
}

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

function showPanel(name) {
  for (const id of ["tab-watch", "tab-learn", "tab-forecast", "detail"]) {
    document.getElementById(id).hidden = id !== name;
  }
  window.scrollTo(0, 0);
}

/* ---------- watchlist ---------- */

function sortKey(item) {
  switch (state.sort) {
    case "day": return item.day_change ?? -Infinity;
    case "1m": return item.return_1m ?? -Infinity;
    case "ytd": return item.return_ytd ?? -Infinity;
    default: return item.name.toLowerCase();
  }
}

function sortItems(items) {
  const desc = state.sort !== "name";
  return [...items].sort((a, b) => {
    const ka = sortKey(a), kb = sortKey(b);
    if (ka === kb) return 0;
    const cmp = ka < kb ? -1 : 1;
    return desc ? -cmp : cmp;
  });
}

function sortBar() {
  return h("div", { class: "sort", role: "group", "aria-label": "Sort holdings" },
    ...SORTS.map(([key, label]) => h("button", {
      type: "button",
      class: state.sort === key ? "active" : "",
      "aria-pressed": state.sort === key ? "true" : "false",
      onclick: () => { state.sort = key; renderWatch(); },
    }, label)));
}

function itemCard(item) {
  return h("button", {
    type: "button",
    class: "card",
    onclick: () => openDetail(item.id),
  },
    h("div", { class: "row" },
      h("strong", {}, item.name),
      h("span", { class: "muted small" }, item.id)),
    h("div", { class: "row" },
      h("span", { class: "price" }, fmtPrice(item.last_price, item.currency)),
      pctSpan("Day", item.day_change)),
    h("div", { class: "row small" },
      h("span", { class: "muted" }, "as of " + item.last_date),
      pctSpan("1M", item.return_1m),
      pctSpan("YTD", item.return_ytd),
      item.stale ? h("span", { class: "stale" }, "stale: last update failed") : null));
}

function errorBanner() {
  const errors = state.index.errors || {};
  const ids = Object.keys(errors);
  if (!ids.length) return null;
  return h("div", { class: "banner" },
    `Could not update: ${ids.join(", ")}. Showing the last good data where available.`);
}

function renderWatch() {
  const root = document.getElementById("tab-watch");
  root.replaceChildren();
  root.append(sortBar());
  const banner = errorBanner();
  if (banner) root.append(banner);

  const items = holdings();
  if (!items.length) {
    root.append(h("div", { class: "empty" }, "No holdings found. Add tickers in config/watchlist.json and run the pipeline."));
    return;
  }
  for (const market of ["US", "IN"]) {
    const group = sortItems(items.filter((i) => i.market === market));
    if (!group.length) continue;
    root.append(h("h2", {}, market === "US" ? "United States" : "India"));
    group.forEach((item) => root.append(itemCard(item)));
  }
  const bench = benchmarks();
  if (bench.length) {
    root.append(h("h2", {}, "Benchmarks"));
    bench.forEach((item) => root.append(itemCard(item)));
  }
}

/* ---------- detail view ---------- */

function drawChart(container, item, days) {
  const rows = days === Infinity ? item.history : item.history.slice(-days);
  container.replaceChildren();
  const values = rows.flatMap((r) => [r.c, r.s50, r.s200]).filter((v) => typeof v === "number");
  if (values.length < 2) {
    container.append(h("p", { class: "muted" }, "Not enough history to draw a chart yet."));
    return;
  }
  const W = 640, H = 240, P = 10;
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i) => P + (rows.length < 2 ? 0 : (i / (rows.length - 1)) * (W - 2 * P));
  const y = (v) => H - P - ((v - lo) / span) * (H - 2 * P);
  const path = (key) => {
    let d = "";
    rows.forEach((r, i) => {
      const v = r[key];
      if (typeof v !== "number") return;
      d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1);
    });
    return d;
  };
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${item.name} price chart` });
  svg.append(
    svgEl("path", { d: path("c"), class: "line-price" }),
    svgEl("path", { d: path("s50"), class: "line-s50" }),
    svgEl("path", { d: path("s200"), class: "line-s200" }),
  );
  container.append(svg, h("p", { class: "legend small muted" },
    "Blue: price. Amber: 50-day average. Purple: 200-day average."));
}

function metricsTable(item) {
  const m = item.metrics;
  const rows = [
    ["1 week", fmtSignedPct(m.return_1w)],
    ["1 month", fmtSignedPct(m.return_1m)],
    ["3 months", fmtSignedPct(m.return_3m)],
    ["1 year", fmtSignedPct(m.return_1y)],
    ["Year to date", fmtSignedPct(m.return_ytd)],
    ["Volatility (1y, annual)", fmtPct(m.volatility_1y)],
    ["Max drawdown (2y)", fmtSignedPct(m.max_drawdown)],
    ["Below peak now", fmtSignedPct(m.current_drawdown)],
    ["Gain needed to recover", m.recovery_gain_needed == null ? "—" : fmtPct(m.recovery_gain_needed)],
    ["50-day average", fmtPrice(m.sma50, item.currency)],
    ["200-day average", fmtPrice(m.sma200, item.currency)],
    ["Correlation with benchmark (1y)", m.correlation_1y == null ? "—" : m.correlation_1y.toFixed(2)],
  ];
  return h("table", { class: "metrics" },
    h("tbody", {}, ...rows.map(([label, value]) =>
      h("tr", {}, h("th", { scope: "row" }, label), h("td", {}, value)))));
}

function forecastBlock(item) {
  const f = item.forecast;
  const pct = Math.round(f.confidence * 100);
  const parts = [
    h("h3", {}, "Forecast range (a teaching estimate)"),
    h("p", { class: "small muted" },
      `${f.method} The band is set to hold about ${pct}% of the time if the past is a fair guide.`),
  ];
  for (const b of f.bands) {
    parts.push(h("p", {},
      `${b.label} (${b.horizon_days} trading days): ${fmtPrice(b.low, item.currency)} to ${fmtPrice(b.high, item.currency)}. ` +
      `Flat guess: ${fmtPrice(b.point, item.currency)}. Trend guess: ${fmtPrice(b.trend_point, item.currency)}.`));
  }
  for (const [label, bt] of Object.entries(f.backtests || {})) {
    if (!bt) continue;
    parts.push(h("p", { class: "small" },
      `Backtest ${label} over ${bt.windows} windows: the band held ${fmtPct(bt.actual_coverage, 0)} of the time ` +
      `(target ${fmtPct(bt.target_coverage, 0)}). Average error, flat guess ${fmtPct(bt.flat_error)}, ` +
      `trend guess ${fmtPct(bt.trend_error)}.`));
  }
  return h("section", { class: "block" }, ...parts);
}

function lessonsBlock(item) {
  if (!item.lessons || !item.lessons.length) {
    return h("p", { class: "muted" }, "Not enough history for lessons yet.");
  }
  return h("div", {}, ...item.lessons.map((l) =>
    h("div", { class: "lesson" }, h("h4", {}, l.title), h("p", {}, l.text))));
}

async function openDetail(id) {
  const root = document.getElementById("detail");
  root.replaceChildren(h("p", { class: "muted" }, "Loading…"));
  showPanel("detail");
  let item;
  try {
    item = await loadItem(id);
  } catch (err) {
    root.replaceChildren(
      h("button", { type: "button", class: "back", onclick: () => showPanel("tab-" + state.tab) }, "← Back"),
      h("p", {}, "Could not load this item: " + err.message));
    return;
  }

  let days = 63;
  const chart = h("div", { class: "chart" });
  const rangeBar = h("div", { class: "range", role: "group", "aria-label": "Chart range" },
    ...RANGES.map(([label, n]) => h("button", {
      type: "button",
      class: n === days ? "active" : "",
      "aria-pressed": n === days ? "true" : "false",
      onclick: (ev) => {
        days = n;
        for (const b of rangeBar.querySelectorAll("button")) {
          const on = b === ev.currentTarget;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", on ? "true" : "false");
        }
        drawChart(chart, item, days);
      },
    }, label)));

  root.replaceChildren(
    h("button", { type: "button", class: "back", onclick: () => showPanel("tab-" + state.tab) }, "← Back"),
    h("h2", { class: "detail-title" }, item.name),
    h("p", { class: "muted small" },
      `${item.id} · ${item.market} · ${item.type.replace("_", " ")} · last close ${item.last_date}`),
    h("div", { class: "price-big" }, fmtPrice(item.last_price, item.currency)),
    rangeBar,
    chart,
    h("h3", {}, "Key numbers"),
    metricsTable(item),
    forecastBlock(item),
    h("h3", {}, "What this shows you"),
    lessonsBlock(item),
  );
  drawChart(chart, item, days);
}

/* ---------- learn and forecasts tabs ---------- */

async function renderLearn() {
  const root = document.getElementById("tab-learn");
  root.replaceChildren(h("p", { class: "muted" }, "Loading lessons…"));
  const items = holdings();
  const loaded = await Promise.allSettled(items.map((i) => loadItem(i.id)));
  root.replaceChildren(h("p", { class: "muted small" },
    "Lessons are built from each item's own history. They explain numbers; they do not tell you what to buy."));
  loaded.forEach((res, idx) => {
    const meta = items[idx];
    root.append(h("h2", {}, meta.name));
    if (res.status !== "fulfilled") {
      root.append(h("p", { class: "muted" }, "Data unavailable right now."));
      return;
    }
    root.append(lessonsBlock(res.value));
  });
}

function scorecardBlock() {
  const sc = state.scorecard;
  if (!sc || !sc.overall || !sc.overall.graded) {
    return h("div", { class: "block" },
      h("h3", {}, "Scorecard"),
      h("p", { class: "muted" },
        "No forecasts have been graded yet. Each run stores today's forecasts, and they are graded once their target dates pass. Come back in a few weeks."),
      sc && sc.pending ? h("p", { class: "small muted" }, `${sc.pending} forecasts pending.`) : null);
  }
  const o = sc.overall;
  const target = fmtPct(sc.target_coverage, 0);
  return h("div", { class: "block" },
    h("h3", {}, "Scorecard (graded forecasts)"),
    h("p", {}, `${o.graded} graded forecasts. ${fmtPct(o.inside_band_rate, 0)} landed inside their band (aim: ${target}).`),
    h("p", {}, `Average error: flat guess ${fmtPct(o.flat_error_avg)}, trend guess ${fmtPct(o.trend_error_avg)}. ` +
      `The trend guess was closer in ${fmtPct(o.trend_beat_flat_rate, 0)} of cases.`),
    h("p", { class: "small muted" },
      "If the band hits far less often than its target, the bands are too narrow. If the trend guess rarely wins, the flat guess is hard to beat."),
    sc.pending ? h("p", { class: "small muted" }, `${sc.pending} forecasts still pending.`) : null);
}

async function renderForecasts() {
  const root = document.getElementById("tab-forecast");
  root.replaceChildren(h("p", { class: "muted" }, "Loading forecasts…"));
  const items = holdings().concat(benchmarks());
  const loaded = await Promise.allSettled(items.map((i) => loadItem(i.id)));
  root.replaceChildren(
    h("p", { class: "muted small" },
      "These are estimates, not predictions. A band shows the range the past would have expected. Read the scorecard to see whether that range has been honest."),
    scorecardBlock());
  loaded.forEach((res, idx) => {
    const meta = items[idx];
    root.append(h("h2", {}, meta.name));
    if (res.status !== "fulfilled") {
      root.append(h("p", { class: "muted" }, "Data unavailable right now."));
      return;
    }
    root.append(forecastBlock(res.value));
  });
}

/* ---------- navigation and startup ---------- */

function setupTabs() {
  for (const button of document.querySelectorAll(".tabs button")) {
    button.addEventListener("click", () => showTab(button.dataset.tab));
  }
}

function showTab(tab) {
  state.tab = tab;
  for (const button of document.querySelectorAll(".tabs button")) {
    const on = button.dataset.tab === tab;
    button.classList.toggle("active", on);
    button.setAttribute("aria-selected", on ? "true" : "false");
  }
  showPanel("tab-" + tab);
  if (tab === "learn") renderLearn();
  if (tab === "forecast") renderForecasts();
}

function showFatal(err) {
  const root = document.getElementById("tab-watch");
  root.replaceChildren(h("div", { class: "banner" },
    "Could not load data yet. The pipeline may not have run. Details: " + err.message));
  showPanel("tab-watch");
}

async function init() {
  setupTabs();
  try {
    state.index = await getJSON("index.json");
    document.getElementById("updated").textContent =
      "Updated " + state.index.updated_at.replace("T", " ").replace(/\+.*$/, "") + " UTC";
    state.scorecard = await getJSON("scorecard.json").catch(() => null);
    renderWatch();
    showTab("watch");
  } catch (err) {
    showFatal(err);
  }
  if (navigator.serviceWorker) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline install is optional */ });
  }
}

document.addEventListener("DOMContentLoaded", init);
