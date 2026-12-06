"""Descriptive metrics computed from a closing-price series.

All functions take a Series indexed by date (ascending) and return a plain
float, or None when there is not enough history to answer honestly.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

TRADING_DAYS = 252
MIN_OBS = 20


def _clean(x):
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else x


def period_return(close: pd.Series, days: int):
    """Simple return over the last `days` observations."""
    if len(close) <= days:
        return None
    return _clean(close.iloc[-1] / close.iloc[-1 - days] - 1)


def ytd_return(close: pd.Series):
    """Return since the last close of the previous calendar year.

    Returns None when the series has no prior-year data, rather than
    pretending the first available date is the start of the year.
    """
    last_year = close.index[-1].year
    prior = close[close.index.year < last_year]
    if prior.empty:
        return None
    return _clean(close.iloc[-1] / prior.iloc[-1] - 1)


def annual_volatility(close: pd.Series, window: int = TRADING_DAYS):
    """Annualised standard deviation of daily log returns."""
    log_ret = np.log(close).diff().dropna().tail(window)
    if len(log_ret) < MIN_OBS:
        return None
    return _clean(log_ret.std(ddof=1) * math.sqrt(TRADING_DAYS))


def drawdown_series(close: pd.Series) -> pd.Series:
    """Fraction below the running peak at each date (0 at a new high)."""
    return close / close.cummax() - 1


def max_drawdown(close: pd.Series):
    """Worst peak-to-trough fall in the series (a negative number)."""
    return _clean(drawdown_series(close).min())


def current_drawdown(close: pd.Series):
    """How far the latest close sits below its peak (0 if at a high)."""
    return _clean(drawdown_series(close).iloc[-1])


def recovery_gain(drawdown: float):
    """Gain needed to get back to the old peak after a given drawdown.

    A 20% fall (-0.20) needs a 25% gain to recover, not 20%.
    """
    if drawdown is None:
        return None
    if drawdown >= 0:
        return 0.0
    return 1 / (1 + drawdown) - 1


def sma(close: pd.Series, window: int):
    """Latest simple moving average, or None if history is shorter than the window."""
    if len(close) < window:
        return None
    return _clean(close.rolling(window).mean().iloc[-1])


def correlation(close: pd.Series, benchmark: pd.Series, window: int = TRADING_DAYS):
    """Correlation of daily log returns with a benchmark over the last `window` days."""
    if benchmark is None or benchmark.empty:
        return None
    a = np.log(close).diff()
    b = np.log(benchmark).diff()
    joined = pd.concat([a, b], axis=1, join="inner").dropna().tail(window)
    if len(joined) < MIN_OBS:
        return None
    return _clean(joined.iloc[:, 0].corr(joined.iloc[:, 1]))


def compute(close: pd.Series, benchmark: pd.Series | None = None) -> dict:
    """All metrics for the dashboard, keyed the way the frontend reads them."""
    close = close.astype(float).dropna()
    dd_now = current_drawdown(close)
    return {
        "return_1w": period_return(close, 5),
        "return_1m": period_return(close, 21),
        "return_3m": period_return(close, 63),
        "return_1y": period_return(close, TRADING_DAYS),
        "return_ytd": ytd_return(close),
        "volatility_1y": annual_volatility(close),
        "max_drawdown": max_drawdown(close),
        "current_drawdown": dd_now,
        "recovery_gain_needed": recovery_gain(dd_now),
        "sma50": sma(close, 50),
        "sma200": sma(close, 200),
        "correlation_1y": correlation(close, benchmark) if benchmark is not None else None,
    }
