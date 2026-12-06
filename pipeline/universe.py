"""Full market directory for search.

Sources (all public, no key needed):
  * US stocks and ETFs: Nasdaq Trader symbol directories (nasdaqlisted, otherlisted)
  * India equities:     NSE EQUITY_L.csv (series EQ only)
  * India mutual funds: AMFI NAVAll.txt (latest NAV for every scheme)

Trends (1D, 1W, 1M, YTD, 1Y) are computed for stocks and ETFs in batches from
Yahoo data. Mutual funds get the latest NAV only, because a full history for
thousands of schemes is too large for a free daily job.

Output: docs/data/universe.json, with short keys to keep the file small.
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import json
import logging
import pathlib
import time

import pandas as pd
import requests

from . import metrics

NASDAQ_LISTED_URL = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt"
OTHER_LISTED_URL = "https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt"
NSE_EQUITY_URL = "https://archives.nseindia.com/content/equities/EQUITY_L.csv"
AMFI_NAV_URL = "https://portal.amfiindia.com/spages/NAVAll.txt"
TIMEOUT = 60
BATCH_SIZE = 100
TREND_TIME_BUDGET_SECONDS = 70 * 60  # stop trend downloads after this; the job must finish within 120 minutes
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; trend-tracker/1.0)"}  # NSE rejects bare clients

log = logging.getLogger("universe")


def _get(url: str) -> str:
    resp = requests.get(url, timeout=TIMEOUT, headers=HEADERS)
    resp.raise_for_status()
    return resp.text


def _is_footer(value: str) -> bool:
    return value.startswith("File Creation Time")


def parse_nasdaq_listed(text: str) -> list[dict]:
    rows = []
    for rec in csv.DictReader(io.StringIO(text), delimiter="|"):
        sym = (rec.get("Symbol") or "").strip()
        if not sym or _is_footer(sym) or rec.get("Test Issue") == "Y":
            continue
        if (rec.get("Financial Status") or "N").strip() not in ("", "N"):
            continue  # deficient or delinquent listings
        rows.append({
            "symbol": sym,
            "name": (rec.get("Security Name") or sym).strip(),
            "yahoo": sym.replace(".", "-"),
            "market": "US",
            "type": "etf" if (rec.get("ETF") or "").strip() == "Y" else "stock",
            "currency": "USD",
        })
    return rows


def parse_other_listed(text: str) -> list[dict]:
    rows = []
    for rec in csv.DictReader(io.StringIO(text), delimiter="|"):
        sym = (rec.get("ACT Symbol") or "").strip()
        if not sym or _is_footer(sym) or rec.get("Test Issue") == "Y":
            continue
        rows.append({
            "symbol": sym,
            "name": (rec.get("Security Name") or sym).strip(),
            "yahoo": sym.replace(".", "-"),
            "market": "US",
            "type": "etf" if (rec.get("ETF") or "").strip() == "Y" else "stock",
            "currency": "USD",
        })
    return rows


def parse_nse_equity(text: str) -> list[dict]:
    rows = []
    reader = csv.DictReader(io.StringIO(text))
    for raw in reader:
        rec = {(k or "").strip(): (v or "").strip() for k, v in raw.items()}
        sym = rec.get("SYMBOL", "")
        if not sym or rec.get("SERIES") != "EQ":
            continue
        rows.append({
            "symbol": sym,
            "name": rec.get("NAME OF COMPANY") or sym,
            "yahoo": f"{sym}.NS",
            "market": "IN",
            "type": "stock",
            "currency": "INR",
        })
    return rows


def parse_amfi(text: str) -> list[dict]:
    """AMFI NAVAll.txt is semicolon-separated with a header row. Columns are found by
    name, because AMFI has added columns over time (e.g. Plan and Option).
    Section headers and blank lines are skipped."""
    lines = text.splitlines()
    header_at = next((i for i, line in enumerate(lines) if line.lower().startswith("scheme code;")), None)
    if header_at is None:
        return []
    columns = [c.strip().lower() for c in lines[header_at].split(";")]
    try:
        i_code = columns.index("scheme code")
        i_name = columns.index("scheme name")
        i_nav = next(i for i, c in enumerate(columns) if c.startswith("net asset value"))
        i_date = next(i for i, c in enumerate(columns) if c.startswith("date"))
    except (ValueError, StopIteration):
        return []
    needed = max(i_code, i_name, i_nav, i_date) + 1
    rows = []
    for line in lines[header_at + 1:]:
        parts = line.split(";")
        if len(parts) < needed:
            continue  # section headers and blank lines
        code = parts[i_code].strip()
        if not code.isdigit():
            continue
        try:
            nav = float(parts[i_nav].strip())
        except ValueError:
            continue  # "N.A." and similar
        rows.append({
            "symbol": code,
            "name": parts[i_name].strip(),
            "yahoo": None,
            "market": "IN",
            "type": "mutual_fund",
            "currency": "INR",
            "nav": nav,
            "nav_date": parts[i_date].strip(),
        })
    return rows


def fetch_directory(sources=None) -> tuple[list[dict], dict]:
    """Return (rows, errors). A failing source is recorded and skipped."""
    sources = sources or {
        "nasdaq": (NASDAQ_LISTED_URL, parse_nasdaq_listed),
        "other": (OTHER_LISTED_URL, parse_other_listed),
        "nse": (NSE_EQUITY_URL, parse_nse_equity),
        "amfi": (AMFI_NAV_URL, parse_amfi),
    }
    rows: list[dict] = []
    errors: dict[str, str] = {}
    for name, (url, parser) in sources.items():
        try:
            text = _get(url)
            parsed = parser(text)
            if not parsed:
                # Show what came back, so a blocked page or a changed format is easy to spot in the log.
                sample = " ".join(text[:120].split())
                raise ValueError(f"no rows parsed (received {len(text)} characters, starting: {sample!r})")
            rows.extend(parsed)
            log.info("directory %s: %d rows", name, len(parsed))
        except Exception as exc:
            errors[name] = str(exc)
            log.warning("directory %s failed: %s", name, exc)
    return rows, errors


def _naive_index(index) -> pd.DatetimeIndex:
    idx = pd.to_datetime(index)
    if idx.tz is not None:
        idx = idx.tz_localize(None)
    return idx.normalize()


def download_batch(symbols: list[str]) -> dict[str, pd.Series]:
    """One Yahoo request for up to BATCH_SIZE symbols. Returns {symbol: close series}."""
    import yfinance as yf

    df = yf.download(
        symbols, period="1y", interval="1d", auto_adjust=True,
        group_by="ticker", threads=True, progress=False, timeout=30,
    )
    out: dict[str, pd.Series] = {}
    if df is None or df.empty:
        return out
    if isinstance(df.columns, pd.MultiIndex):
        present = set(df.columns.get_level_values(0))
        for sym in symbols:
            if sym in present and "Close" in df[sym].columns:
                close = df[sym]["Close"].dropna()
                if len(close):
                    close.index = _naive_index(close.index)
                    out[sym] = close.astype(float).sort_index()
    elif len(symbols) == 1 and "Close" in df.columns:
        close = df["Close"].dropna()
        if len(close):
            close.index = _naive_index(close.index)
            out[symbols[0]] = close.astype(float).sort_index()
    return out


def fetch_snapshots(symbols: list[str], downloader=download_batch, sleep: float = 1.5,
                    budget_seconds: float = TREND_TIME_BUDGET_SECONDS):
    prices: dict[str, pd.Series] = {}
    errors: dict[str, str] = {}
    batches = [symbols[i:i + BATCH_SIZE] for i in range(0, len(symbols), BATCH_SIZE)]
    started = time.monotonic()
    empty_streak = 0
    for n, batch in enumerate(batches, 1):
        if empty_streak >= 3:
            errors["yahoo"] = "stopped: three batches in a row returned no data (Yahoo is refusing requests)"
            log.warning("stopping trend downloads: three empty batches in a row")
            break
        if time.monotonic() - started > budget_seconds:
            errors["time budget"] = f"stopped after {n - 1} of {len(batches)} batches; the rest keep their previous values"
            log.warning("trend time budget reached after %d of %d batches", n - 1, len(batches))
            break
        t0 = time.monotonic()
        try:
            got = downloader(batch)
        except Exception:  # retry once, then keep going
            time.sleep(sleep * 3)
            try:
                got = downloader(batch)
            except Exception as exc2:
                errors[f"batch {n}"] = str(exc2)
                got = {}
                log.warning("batch %d failed: %s", n, exc2)
        prices.update(got)
        empty_streak = 0 if got else empty_streak + 1
        log.info("trend batch %d/%d: %d of %d symbols with data, %.1fs, %.0f min elapsed",
                 n, len(batches), len(got), len(batch), time.monotonic() - t0,
                 (time.monotonic() - started) / 60)
        if sleep and n < len(batches):
            time.sleep(sleep)
    return prices, errors


def _r(x, digits=4):
    return None if x is None or pd.isna(x) else round(float(x), digits)


def compute_row(meta: dict, close: pd.Series) -> dict:
    last = float(close.iloc[-1])
    day = float(close.iloc[-1] / close.iloc[-2] - 1) if len(close) >= 2 else None
    return {
        "s": meta["symbol"],
        "n": meta["name"],
        "y": meta["yahoo"],
        "m": meta["market"],
        "t": meta["type"],
        "c": meta["currency"],
        "p": _r(last),
        "d": _r(day),
        "w": _r(metrics.period_return(close, 5)),
        "mo": _r(metrics.period_return(close, 21)),
        "ytd": _r(metrics.ytd_return(close)),
        "yr": _r(metrics.period_return(close, metrics.TRADING_DAYS)),
        "dt": close.index[-1].date().isoformat(),
    }


def fund_row(meta: dict) -> dict:
    return {
        "s": meta["symbol"],
        "n": meta["name"],
        "y": None,
        "m": meta["market"],
        "t": meta["type"],
        "c": meta["currency"],
        "p": _r(meta["nav"]),
        "d": None,
        "w": None,
        "mo": None,
        "ytd": None,
        "yr": None,
        "dt": meta.get("nav_date"),
    }


def _previous_rows(path: pathlib.Path) -> dict[str, dict]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return {r["s"] + "|" + r["m"]: r for r in data.get("rows", [])}


def build(out_dir: pathlib.Path, now: dt.datetime, *, sources=None, downloader=download_batch,
          sleep: float = 1.5) -> dict:
    """Build docs/data/universe.json. Keeps the previous file if nothing could be fetched."""
    path = out_dir / "universe.json"
    rows, errors = fetch_directory(sources)
    if not rows:
        log.error("no directory rows; keeping previous universe.json")
        return {"ok": False, "errors": errors}

    previous = _previous_rows(path)
    # Preferred shares and other special classes (e.g. "BAC$M") have no Yahoo equivalent, so skip them.
    tradable = [r for r in rows if r["yahoo"] and "$" not in r["yahoo"]]
    prices, price_errors = fetch_snapshots([r["yahoo"] for r in tradable], downloader, sleep)

    out_rows: list[dict] = []
    stale = 0
    for meta in rows:
        if meta["type"] == "mutual_fund":
            out_rows.append(fund_row(meta))
            continue
        close = prices.get(meta["yahoo"])
        if close is not None and len(close) >= 2:
            out_rows.append(compute_row(meta, close))
        elif meta["symbol"] + "|" + meta["market"] in previous:
            old = dict(previous[meta["symbol"] + "|" + meta["market"]])
            old["stale"] = True
            out_rows.append(old)
            stale += 1
    # Tickers with no price data and no earlier record are left out (delisted or untraded).
    payload = {
        "updated_at": now.isoformat(timespec="seconds"),
        "count": len(out_rows),
        "stale": stale,
        "errors": {**errors, **price_errors},
        "rows": out_rows,
    }
    path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    log.info("universe: %d rows (%d stale)", len(out_rows), stale)
    return {"ok": True, "count": len(out_rows), "stale": stale, "errors": payload["errors"]}
