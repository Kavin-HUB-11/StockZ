"""Prediction scorecard.

Every run stores one forecast per item per horizon (keyed so it is never stored
twice). When the target date has data, the forecast is graded against what
actually happened. Over time this shows whether the bands are honest and
whether the trend guess really beats the flat guess.
"""
from __future__ import annotations

import math

import pandas as pd

from . import forecast as fc


def _key(item_id: str, label: str, made_on: str) -> str:
    return f"{item_id}|{label}|{made_on}"


def add_forecasts(records: list[dict], closes: dict, horizons: dict, confidence: float) -> list[dict]:
    existing = {r["key"] for r in records}
    out = list(records)
    for item_id, close in closes.items():
        if close is None or len(close) < 2:
            continue
        made_on = close.index[-1].date().isoformat()
        last = float(close.iloc[-1])
        drift = fc.drift_estimate(close) or 0.0
        for label, horizon in horizons.items():
            key = _key(item_id, label, made_on)
            if key in existing:
                continue
            band = fc.band(close, horizon, confidence)
            if band is None:
                continue
            # Approximation: N business days ahead. Holidays shift this slightly;
            # grading uses the last close on or before this date.
            target = pd.bdate_range(made_on, periods=horizon + 1)[-1].date().isoformat()
            out.append({
                "key": key,
                "id": item_id,
                "horizon": label,
                "horizon_days": horizon,
                "made_on": made_on,
                "target_date": target,
                "last": last,
                "low": band["low"],
                "high": band["high"],
                "point_flat": last,
                "point_trend": last * math.exp(drift * horizon),
                "graded": False,
            })
            existing.add(key)
    return out


def grade(records: list[dict], closes: dict) -> list[dict]:
    for rec in records:
        if rec.get("graded"):
            continue
        close = closes.get(rec["id"])
        if close is None or len(close) == 0:
            continue
        target = pd.Timestamp(rec["target_date"])
        if close.index[-1] < target:
            continue  # the target date has not arrived in the data yet
        window = close.loc[:target]
        if window.empty:
            continue
        actual = float(window.iloc[-1])
        rec.update({
            "graded": True,
            "actual": actual,
            "within_band": bool(rec["low"] <= actual <= rec["high"]),
            "flat_error": abs(actual - rec["point_flat"]) / rec["last"],
            "trend_error": abs(actual - rec["point_trend"]) / rec["last"],
        })
    return records


def _block(rows: list[dict]) -> dict:
    if not rows:
        return {"graded": 0}
    n = len(rows)
    return {
        "graded": n,
        "inside_band_rate": sum(r["within_band"] for r in rows) / n,
        "flat_error_avg": sum(r["flat_error"] for r in rows) / n,
        "trend_error_avg": sum(r["trend_error"] for r in rows) / n,
        "trend_beat_flat_rate": sum(r["trend_error"] < r["flat_error"] for r in rows) / n,
    }


def summarize(records: list[dict], confidence: float) -> dict:
    graded = [r for r in records if r.get("graded")]
    labels = sorted({r["horizon"] for r in graded})
    return {
        "target_coverage": confidence,
        "pending": len(records) - len(graded),
        "overall": _block(graded),
        "by_horizon": {label: _block([r for r in graded if r["horizon"] == label]) for label in labels},
    }
