"""Plain-English lessons built from one item's own numbers.

Every sentence cites a number the app computed, so the lessons teach by example
instead of giving generic advice.
"""
from __future__ import annotations

import math

TRADING_DAYS_PER_MONTH = 21


def _pct(x: float, digits: int = 0) -> str:
    return f"{abs(x) * 100:.{digits}f}%"


def build(name: str, metrics: dict, forecast: dict) -> list[dict]:
    lessons: list[dict] = []

    vol = metrics.get("volatility_1y")
    if vol is not None:
        monthly = vol * math.sqrt(TRADING_DAYS_PER_MONTH / 252)
        lessons.append({
            "title": "How bumpy is it?",
            "text": (
                f"{name} has moved about {_pct(vol)} a year (annualised volatility). "
                f"A typical one-month swing is roughly {_pct(monthly, 1)} either way. "
                "Higher volatility means a wider range of likely outcomes."
            ),
        })

    dd = metrics.get("current_drawdown")
    need = metrics.get("recovery_gain_needed")
    if dd is not None and dd < -0.01 and need is not None:
        lessons.append({
            "title": "Losses and recoveries are not symmetric",
            "text": (
                f"{name} is {_pct(dd, 1)} below its peak, so it needs a gain of {_pct(need, 1)} "
                "to get back there. Falls and recoveries are not symmetric: a 20% fall needs "
                "a 25% gain, and a 50% fall needs a 100% gain."
            ),
        })

    sma50, sma200 = metrics.get("sma50"), metrics.get("sma200")
    if sma50 is not None and sma200 is not None:
        side = "above" if sma50 > sma200 else "below"
        lessons.append({
            "title": "Moving averages",
            "text": (
                f"The 50-day average is {side} the 200-day average. Traders use this as a rough "
                "trend signal. It describes the past; it does not predict the future, and it "
                "has often failed on its own."
            ),
        })

    corr = metrics.get("correlation_1y")
    if corr is not None:
        lessons.append({
            "title": "Does it move with the market?",
            "text": (
                f"Over the last year, {name} had a correlation of {corr:.2f} with its benchmark. "
                "A value near 1 means they move together. Lower values mean more independent "
                "moves, which can help diversification."
            ),
        })

    bt = (forecast.get("backtests") or {}).get("1M")
    if bt:
        lessons.append({
            "title": "How well did a 1-month band hold?",
            "text": (
                f"In {bt['windows']} past one-month windows for {name}, the band contained the "
                f"actual price {_pct(bt['actual_coverage'])} of the time. The target was "
                f"{_pct(bt['target_coverage'])}. The gap shows how well the past predicted the next move."
            ),
        })
        winner = "the trend guess" if bt["trend_beats_flat"] else "the flat guess (today's price)"
        lessons.append({
            "title": "Did a simple trend beat 'no change'?",
            "text": (
                f"Over those same windows, {winner} was closer on average. Flat error "
                f"{_pct(bt['flat_error'], 1)}, trend error {_pct(bt['trend_error'], 1)}. "
                "A single result like this is weak evidence. Check it across more stocks and periods."
            ),
        })

    return lessons
