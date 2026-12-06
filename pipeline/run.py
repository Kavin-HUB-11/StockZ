"""Pipeline entry point.

Run locally or from GitHub Actions:
    python -m pipeline.run

Writes:
    docs/data/index.json        summary of every item (read by the home screen)
    docs/data/<id>.json         full history, metrics, forecasts and lessons per item
    docs/data/scorecard.json    graded forecast summary
    data/forecasts.json         raw forecast records (private working state)
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import pathlib
import re
import sys

import pandas as pd

from . import forecast, lessons, metrics, providers, scorecard, universe

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config" / "watchlist.json"
DATA_OUT = ROOT / "docs" / "data"
STATE_DIR = ROOT / "data"
HISTORY_YEARS = 2

VALID_MARKETS = {"US", "IN"}
VALID_TYPES = {"stock", "etf", "index", "mutual_fund"}
RESERVED_IDS = {"index", "scorecard"}
ID_RE = re.compile(r"[A-Za-z0-9_-]+")

log = logging.getLogger("pipeline")


def validate_config(cfg: dict) -> None:
    seen: set[str] = set()
    for item in cfg["items"]:
        for key in ("id", "market", "type"):
            if key not in item:
                raise ValueError(f"item {item!r} is missing '{key}'")
        iid = item["id"]
        if not isinstance(iid, str) or not ID_RE.fullmatch(iid) or iid in RESERVED_IDS:
            raise ValueError(f"invalid id {iid!r}: use letters, digits, '_' or '-' only")
        if iid in seen:
            raise ValueError(f"duplicate id {iid!r}")
        seen.add(iid)
        if item["market"] not in VALID_MARKETS:
            raise ValueError(f"{iid}: market must be one of {sorted(VALID_MARKETS)}")
        if item["type"] not in VALID_TYPES:
            raise ValueError(f"{iid}: type must be one of {sorted(VALID_TYPES)}")
        if item["type"] != "mutual_fund" and not item.get("symbol"):
            raise ValueError(f"{iid}: non-fund items need a 'symbol'")
    for market, bench_id in cfg.get("benchmarks", {}).items():
        if bench_id not in seen:
            raise ValueError(f"benchmark {bench_id!r} for {market} is not in items")


def fetch_item(item: dict):
    """Return (close_series, name) for one config item, or raise."""
    if item["type"] == "mutual_fund":
        code = str(item.get("scheme_code", "")).strip()
        if not code or code.upper().startswith("REPLACE"):
            raise providers.FetchError("scheme_code not set in config")
        close, fetched_name = providers.fetch_amfi_nav(code)
    else:
        close = providers.fetch_yahoo_close(item["symbol"])
        fetched_name = item.get("symbol")

    cutoff = close.index[-1] - pd.DateOffset(years=HISTORY_YEARS)
    close = close[close.index >= cutoff]
    if len(close) < 2:
        raise providers.FetchError("not enough history")
    return close, item.get("name") or fetched_name


def _round(x, digits: int = 4):
    if x is None or pd.isna(x):
        return None
    return round(float(x), digits)


def build_payload(item: dict, name: str, close: pd.Series, bench_id, bench_close, now: dt.datetime) -> dict:
    sma50 = close.rolling(50).mean()
    sma200 = close.rolling(200).mean()
    history = [
        {"d": idx.date().isoformat(), "c": _round(c), "s50": _round(a), "s200": _round(b)}
        for idx, c, a, b in zip(close.index, close.values, sma50.values, sma200.values)
    ]
    day_change = _round(close.iloc[-1] / close.iloc[-2] - 1) if len(close) >= 2 else None
    m = metrics.compute(close, bench_close)
    fc_block = forecast.build(close)
    return {
        "id": item["id"],
        "name": name,
        "symbol": item.get("symbol") or item.get("scheme_code"),
        "market": item["market"],
        "type": item["type"],
        "role": item.get("role", "holding"),
        "currency": "USD" if item["market"] == "US" else "INR",
        "benchmark": bench_id,
        "updated_at": now.isoformat(timespec="seconds"),
        "last_date": close.index[-1].date().isoformat(),
        "last_price": _round(close.iloc[-1]),
        "day_change": day_change,
        "metrics": m,
        "forecast": fc_block,
        "lessons": lessons.build(name, m, fc_block),
        "history": history,
    }


def index_row(payload: dict, stale: bool) -> dict:
    m = payload["metrics"]
    return {
        "id": payload["id"],
        "name": payload["name"],
        "symbol": payload.get("symbol"),
        "market": payload["market"],
        "type": payload["type"],
        "role": payload.get("role", "holding"),
        "currency": payload["currency"],
        "last_date": payload["last_date"],
        "last_price": payload["last_price"],
        "day_change": payload["day_change"],
        "return_1m": m.get("return_1m"),
        "return_ytd": m.get("return_ytd"),
        "stale": stale,
    }


def _load_previous(path: pathlib.Path):
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None


def run(config_path=CONFIG_PATH, out_dir=DATA_OUT, state_dir=STATE_DIR, now=None,
        with_universe: bool = True) -> int:
    now = now or dt.datetime.now(dt.timezone.utc)
    cfg = json.loads(pathlib.Path(config_path).read_text(encoding="utf-8"))
    validate_config(cfg)
    items = [i for i in cfg["items"] if i.get("enabled", True)]
    out_dir.mkdir(parents=True, exist_ok=True)
    state_dir.mkdir(parents=True, exist_ok=True)

    closes: dict[str, pd.Series] = {}
    names: dict[str, str] = {}
    errors: dict[str, str] = {}
    for item in items:
        try:
            close, name = fetch_item(item)
            closes[item["id"]] = close
            names[item["id"]] = name
            log.info("fetched %s (%d rows)", item["id"], len(close))
        except Exception as exc:  # one bad ticker must not stop the whole run
            errors[item["id"]] = str(exc)
            log.warning("failed %s: %s", item["id"], exc)

    bench_map = cfg.get("benchmarks", {})
    payloads: dict[str, dict] = {}
    for item in items:
        iid = item["id"]
        if iid not in closes:
            continue
        bench_id = bench_map.get(item["market"])
        bench_close = closes.get(bench_id) if bench_id and bench_id != iid else None
        payload = build_payload(item, names[iid], closes[iid], bench_id, bench_close, now)
        payloads[iid] = payload
        (out_dir / f"{iid}.json").write_text(json.dumps(payload, indent=1), encoding="utf-8")

    rows = []
    for item in items:
        iid = item["id"]
        if iid in payloads:
            rows.append(index_row(payloads[iid], stale=False))
            continue
        previous = _load_previous(out_dir / f"{iid}.json")
        if previous is not None:  # keep last good data, flagged as stale
            rows.append(index_row(previous, stale=True))

    records_path = state_dir / "forecasts.json"
    records = json.loads(records_path.read_text(encoding="utf-8")) if records_path.exists() else []
    records = scorecard.add_forecasts(records, closes, forecast.HORIZONS, forecast.CONFIDENCE)
    records = scorecard.grade(records, closes)
    summary = scorecard.summarize(records, forecast.CONFIDENCE)
    records_path.write_text(json.dumps(records, indent=1), encoding="utf-8")
    (out_dir / "scorecard.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")

    index = {
        "updated_at": now.isoformat(timespec="seconds"),
        "items": rows,
        "errors": errors,
        "disclaimer": "Educational only. Not investment advice. Prices may be delayed or incomplete.",
    }
    (out_dir / "index.json").write_text(json.dumps(index, indent=1), encoding="utf-8")

    if with_universe:
        uni = universe.build(out_dir, now)
        log.info("search directory: %s", uni)

    log.info("done: %d updated, %d failed", len(payloads), len(errors))
    return 0 if payloads else 1


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    sys.exit(run(with_universe="--skip-universe" not in sys.argv))
