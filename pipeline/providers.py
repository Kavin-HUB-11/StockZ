"""Data providers.

Each function returns a pandas Series of daily closing values indexed by date
(ascending). Errors raise FetchError so one bad ticker never stops the run.
"""
from __future__ import annotations

import pandas as pd
import requests

MFAPI_URL = "https://api.mfapi.in/mf/{code}"  # community wrapper around AMFI's daily NAV data
REQUEST_TIMEOUT = 30


class FetchError(RuntimeError):
    """Raised when a provider returns no usable data."""


def fetch_yahoo_close(symbol: str, period: str = "2y") -> pd.Series:
    """Daily adjusted closes for a Yahoo symbol (e.g. AAPL, RELIANCE.NS, ^NSEI).

    yfinance is imported lazily so the metric and forecast code can be tested
    without the network or the package installed.
    """
    import yfinance as yf

    hist = yf.Ticker(symbol).history(period=period, auto_adjust=True)
    if hist is None or hist.empty or "Close" not in hist.columns:
        raise FetchError(f"no price data returned for {symbol}")

    close = hist["Close"].dropna()
    index = pd.to_datetime(close.index)
    if index.tz is not None:
        index = index.tz_localize(None)  # keep the local calendar date
    close.index = index.normalize()
    close = close[~close.index.duplicated(keep="last")].sort_index()
    close.name = symbol
    if close.empty:
        raise FetchError(f"no closing prices for {symbol}")
    return close.astype(float)


def fetch_amfi_nav(scheme_code: str) -> tuple[pd.Series, str]:
    """Daily NAV history for an Indian mutual fund scheme code.

    Returns (nav_series, scheme_name). NAVs are published once per day after
    the market closes, so this series has one point per trading day.
    """
    resp = requests.get(MFAPI_URL.format(code=scheme_code), timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    payload = resp.json()

    rows = payload.get("data") or []
    if not rows:
        raise FetchError(f"no NAV data for scheme {scheme_code}")

    df = pd.DataFrame(rows)
    df["date"] = pd.to_datetime(df["date"], format="%d-%m-%Y", errors="coerce")
    df["nav"] = pd.to_numeric(df["nav"], errors="coerce")
    df = df.dropna(subset=["date", "nav"])
    if df.empty:
        raise FetchError(f"NAV rows for scheme {scheme_code} could not be parsed")

    nav = df.drop_duplicates("date", keep="last").set_index("date")["nav"].sort_index()
    nav.name = scheme_code
    name = (payload.get("meta") or {}).get("scheme_name") or scheme_code
    return nav.astype(float), name
