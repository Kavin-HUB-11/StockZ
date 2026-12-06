"""Teaching forecasts.

Nothing here predicts a price. The module shows:
  * a range (volatility band) that widens with the horizon,
  * a "flat" guess (tomorrow equals today) as the baseline,
  * a "trend" guess (recent average drift carried forward),
  * walk-forward backtests showing how often the band held and how each guess
    would have fared on past data.
"""
from __future__ import annotations

import math
from statistics import NormalDist

import numpy as np
import pandas as pd

HORIZONS = {"1M": 21, "3M": 63}  # horizons in trading days
CONFIDENCE = 0.8
VOL_WINDOW = 60
MIN_RETURNS = 20
BACKTEST_MIN_HISTORY = 2 * VOL_WINDOW
BACKTEST_STEP = 5
METHOD = (
    "Band = last close x exp(+/- z x daily volatility x sqrt(horizon)), using the "
    "last 60 trading days of volatility and zero drift. The trend guess adds the "
    "last 60 days' average daily move."
)


def z_score(confidence: float) -> float:
    if not 0 < confidence < 1:
        raise ValueError("confidence must be between 0 and 1")
    return NormalDist().inv_cdf(0.5 + confidence / 2)


def log_returns(close: pd.Series) -> pd.Series:
    return np.log(close.astype(float)).diff().dropna()


def daily_vol(close: pd.Series, window: int = VOL_WINDOW):
    r = log_returns(close).tail(window)
    return float(r.std(ddof=1)) if len(r) >= MIN_RETURNS else None


def drift_estimate(close: pd.Series, window: int = VOL_WINDOW):
    r = log_returns(close).tail(window)
    return float(r.mean()) if len(r) >= MIN_RETURNS else None


def band(close: pd.Series, horizon: int, confidence: float = CONFIDENCE, window: int = VOL_WINDOW):
    """Symmetric (in log terms) range around the last close, with zero drift."""
    sig = daily_vol(close, window)
    if sig is None:
        return None
    last = float(close.iloc[-1])
    spread = z_score(confidence) * sig * math.sqrt(horizon)
    return {
        "horizon_days": horizon,
        "confidence": confidence,
        "point": last,
        "low": last * math.exp(-spread),
        "high": last * math.exp(spread),
    }


def backtest(
    close: pd.Series,
    horizon: int,
    confidence: float = CONFIDENCE,
    window: int = VOL_WINDOW,
    min_history: int = BACKTEST_MIN_HISTORY,
    step: int = BACKTEST_STEP,
):
    """Walk-forward test of the band and the two guesses.

    At each past date we only use data up to that date, then check the outcome
    `horizon` trading days later. Windows overlap (step < horizon), so results
    are not independent; treat them as a rough guide, not statistical proof.
    """
    close = close.astype(float)
    n = len(close)
    inside = 0
    total = 0
    flat_errors: list[float] = []
    trend_errors: list[float] = []
    widths: list[float] = []

    for end in range(min_history, n - horizon, step):
        hist = close.iloc[:end]
        last = float(hist.iloc[-1])
        target = float(close.iloc[end - 1 + horizon])
        b = band(hist, horizon, confidence, window)
        d = drift_estimate(hist, window)
        if b is None or d is None:
            continue
        total += 1
        inside += int(b["low"] <= target <= b["high"])
        flat_errors.append(abs(target - last) / last)
        trend_errors.append(abs(target - last * math.exp(d * horizon)) / last)
        widths.append((b["high"] - b["low"]) / last)

    if total == 0:
        return None
    flat_error = float(np.mean(flat_errors))
    trend_error = float(np.mean(trend_errors))
    return {
        "windows": total,
        "horizon_days": horizon,
        "target_coverage": confidence,
        "actual_coverage": inside / total,
        "flat_error": flat_error,
        "trend_error": trend_error,
        "trend_beats_flat": trend_error < flat_error,
        "avg_band_width": float(np.mean(widths)),
    }


def build(close: pd.Series, confidence: float = CONFIDENCE) -> dict:
    """Everything the frontend needs for the forecast section of one item."""
    close = close.astype(float)
    last = float(close.iloc[-1])
    drift = drift_estimate(close)
    bands = []
    for label, horizon in HORIZONS.items():
        b = band(close, horizon, confidence)
        if b is None:
            continue
        b["label"] = label
        b["trend_point"] = last * math.exp((drift or 0.0) * horizon)
        bands.append(b)
    backtests = {label: backtest(close, h, confidence) for label, h in HORIZONS.items()}
    return {
        "method": METHOD,
        "confidence": confidence,
        "drift_per_day": drift,
        "bands": bands,
        "backtests": backtests,
    }
