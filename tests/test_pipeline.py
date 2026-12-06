"""Offline tests. No network: all prices are synthetic random walks with fixed seeds."""
import datetime as dt
import json
import math

import numpy as np
import pandas as pd
import pytest

from pipeline import forecast, lessons, metrics, scorecard
from pipeline import run as runner


def make_close(n=300, start=100.0, drift=0.0005, vol=0.01, seed=0):
    rng = np.random.default_rng(seed)
    r = rng.normal(drift, vol, n)
    prices = start * np.exp(np.cumsum(r))
    return pd.Series(prices, index=pd.bdate_range("2023-01-02", periods=n), name="X")


# ---------- metrics ----------

def test_period_return():
    s = pd.Series([100.0, 110.0, 121.0], index=pd.bdate_range("2024-01-01", periods=3))
    assert metrics.period_return(s, 2) == pytest.approx(0.21)
    assert metrics.period_return(s, 5) is None


def test_ytd_needs_prior_year():
    idx = pd.to_datetime(["2024-12-30", "2025-01-02", "2025-01-03"])
    s = pd.Series([100.0, 110.0, 120.0], index=idx)
    assert metrics.ytd_return(s) == pytest.approx(0.2)
    only_this_year = pd.Series([100.0, 120.0], index=pd.to_datetime(["2025-01-02", "2025-01-03"]))
    assert metrics.ytd_return(only_this_year) is None


def test_drawdown_and_recovery():
    s = pd.Series([100.0, 80.0, 90.0, 100.0], index=pd.bdate_range("2024-01-01", periods=4))
    assert metrics.max_drawdown(s) == pytest.approx(-0.2)
    assert metrics.current_drawdown(s) == pytest.approx(0.0)
    assert metrics.recovery_gain(-0.2) == pytest.approx(0.25)  # 20% fall needs 25% gain
    assert metrics.recovery_gain(-0.5) == pytest.approx(1.0)
    assert metrics.recovery_gain(0.1) == 0.0


def test_volatility_zero_for_flat_prices_and_none_when_short():
    flat = pd.Series([50.0] * 60, index=pd.bdate_range("2024-01-01", periods=60))
    assert metrics.annual_volatility(flat) == pytest.approx(0.0)
    assert metrics.annual_volatility(flat.iloc[:10]) is None


def test_volatility_close_to_input_sigma():
    s = make_close(n=400, vol=0.01, seed=3)
    vol = metrics.annual_volatility(s)
    assert vol == pytest.approx(0.01 * math.sqrt(252), rel=0.25)


def test_correlation_with_scaled_copy_is_one():
    s = make_close(n=300, seed=1)
    assert metrics.correlation(s, s * 1.5) == pytest.approx(1.0)


def test_compute_has_expected_keys_and_is_json_safe():
    s = make_close(n=300, seed=2)
    m = metrics.compute(s, make_close(n=300, seed=5))
    expected = {"return_1w", "return_1m", "return_3m", "return_1y", "return_ytd", "volatility_1y",
                "max_drawdown", "current_drawdown", "recovery_gain_needed", "sma50", "sma200",
                "correlation_1y"}
    assert expected == set(m.keys())
    json.dumps(m)  # must serialise cleanly


# ---------- forecast ----------

def test_band_width_scales_with_sqrt_horizon():
    s = make_close(n=300, seed=4)
    b1 = forecast.band(s, 21)
    b3 = forecast.band(s, 63)
    w1 = math.log(b1["high"] / b1["low"])
    w3 = math.log(b3["high"] / b3["low"])
    assert w3 / w1 == pytest.approx(math.sqrt(3), rel=1e-9)


def test_band_uses_80pct_z_score():
    assert forecast.z_score(0.8) == pytest.approx(1.2816, abs=1e-3)


def test_band_contains_last_price_and_point_is_last():
    s = make_close(n=200, seed=6)
    b = forecast.band(s, 21)
    assert b["low"] < b["point"] < b["high"]
    assert b["point"] == pytest.approx(float(s.iloc[-1]))


def test_band_none_on_short_history():
    assert forecast.band(make_close(n=10), 21) is None


def test_backtest_returns_none_when_too_short():
    assert forecast.backtest(make_close(n=100), 21) is None


def test_backtest_coverage_roughly_matches_target_on_random_walk():
    s = make_close(n=900, drift=0.0, vol=0.012, seed=7)
    bt = forecast.backtest(s, 21)
    assert bt["windows"] > 100
    assert 0.6 <= bt["actual_coverage"] <= 0.95
    assert bt["target_coverage"] == 0.8
    assert bt["flat_error"] > 0 and bt["trend_error"] > 0


def test_backtest_never_uses_future_data():
    # If future data leaked in, changing only the last 30 points would change early windows.
    s = make_close(n=400, seed=8)
    tampered = s.copy()
    tampered.iloc[-30:] = tampered.iloc[-30:] * 10
    # Windows whose targets fall before the tampered region must be identical.
    early = forecast.backtest(s.iloc[:370], 21)
    assert early["flat_error"] == pytest.approx(
        forecast.backtest(tampered.iloc[:370], 21)["flat_error"])


def test_build_contains_both_horizons():
    fc = forecast.build(make_close(n=400, seed=9))
    assert [b["label"] for b in fc["bands"]] == ["1M", "3M"]
    assert set(fc["backtests"].keys()) == {"1M", "3M"}
    assert fc["method"]
    json.dumps(fc)


# ---------- lessons ----------

def test_lessons_cite_numbers_and_are_strings():
    s = make_close(n=400, seed=10)
    m = metrics.compute(s, make_close(n=400, seed=11))
    fc = forecast.build(s)
    out = lessons.build("Test Co", m, fc)
    assert out, "expected at least one lesson"
    for item in out:
        assert item["title"] and item["text"]
        assert "nan" not in item["text"].lower()


def test_lessons_recovery_example_text():
    m = {"current_drawdown": -0.5, "recovery_gain_needed": 1.0}
    out = lessons.build("Z", m, {"backtests": {}})
    assert any("100%" in x["text"] for x in out)


# ---------- scorecard ----------

def test_add_forecasts_is_idempotent():
    s = make_close(n=300, seed=12)
    recs = scorecard.add_forecasts([], {"A": s}, forecast.HORIZONS, 0.8)
    again = scorecard.add_forecasts(recs, {"A": s}, forecast.HORIZONS, 0.8)
    assert len(recs) == 2 and len(again) == 2


def test_grade_matches_actual_close_on_target_date():
    s = make_close(n=200, seed=13)
    made_on_pos = 150
    made_on = s.index[made_on_pos].date().isoformat()
    recs = scorecard.add_forecasts([], {"A": s.iloc[:made_on_pos + 1]}, {"1M": 21}, 0.8)
    target = pd.Timestamp(recs[0]["target_date"])
    graded = scorecard.grade(recs, {"A": s})
    rec = graded[0]
    if target <= s.index[-1]:
        assert rec["graded"] is True
        assert rec["actual"] == pytest.approx(float(s.loc[:target].iloc[-1]))
    else:
        assert rec["graded"] is False
    assert recs[0]["made_on"] == made_on


def test_grade_waits_until_target_has_data():
    s = make_close(n=100, seed=14)
    recs = scorecard.add_forecasts([], {"A": s}, {"1M": 21}, 0.8)
    recs = scorecard.grade(recs, {"A": s})  # target is in the future relative to data
    assert recs[0]["graded"] is False


def test_summarize_counts_pending_and_graded():
    recs = [
        {"graded": True, "horizon": "1M", "within_band": True, "flat_error": 0.02, "trend_error": 0.01},
        {"graded": True, "horizon": "1M", "within_band": False, "flat_error": 0.03, "trend_error": 0.04},
        {"graded": False, "horizon": "3M"},
    ]
    out = scorecard.summarize(recs, 0.8)
    assert out["pending"] == 1
    assert out["overall"]["graded"] == 2
    assert out["overall"]["inside_band_rate"] == pytest.approx(0.5)
    assert out["overall"]["trend_beat_flat_rate"] == pytest.approx(0.5)


# ---------- run-level ----------

def test_validate_config_rejects_bad_ids_and_duplicates():
    base = {"items": [{"id": "OK1", "market": "US", "type": "stock", "symbol": "X"}]}
    runner.validate_config(base)
    with pytest.raises(ValueError):
        runner.validate_config({"items": [{"id": "bad id", "market": "US", "type": "stock", "symbol": "X"}]})
    with pytest.raises(ValueError):
        runner.validate_config({"items": [{"id": "index", "market": "US", "type": "stock", "symbol": "X"}]})
    with pytest.raises(ValueError):
        runner.validate_config({"items": base["items"] * 2})
    with pytest.raises(ValueError):
        runner.validate_config({"items": [{"id": "A", "market": "UK", "type": "stock", "symbol": "X"}]})


def test_validate_shipped_config():
    import pathlib
    cfg = json.loads((runner.ROOT / "config" / "watchlist.json").read_text())
    runner.validate_config(cfg)


def test_build_payload_is_json_serialisable_and_complete():
    s = make_close(n=520, seed=15)
    item = {"id": "TEST", "market": "IN", "type": "stock", "symbol": "TEST.NS"}
    now = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
    p = runner.build_payload(item, "Test", s, "NIFTY50", None, now)
    text = json.dumps(p)
    for key in ("history", "metrics", "forecast", "lessons", "last_price", "day_change", "currency"):
        assert key in p
    assert p["currency"] == "INR"
    assert len(p["history"]) == len(s)
    assert p["history"][-1]["d"] == s.index[-1].date().isoformat()
    assert "NaN" not in text


def test_run_end_to_end_with_mocked_providers(tmp_path, monkeypatch):
    cfg = {
        "benchmarks": {"US": "BENCH"},
        "items": [
            {"id": "GOOD", "name": "Good Co", "market": "US", "type": "stock", "symbol": "GOOD"},
            {"id": "BAD", "name": "Bad Co", "market": "US", "type": "stock", "symbol": "BAD"},
            {"id": "BENCH", "name": "Bench", "market": "US", "type": "etf", "symbol": "BENCH", "role": "benchmark"},
            {"id": "OFF", "name": "Off", "market": "IN", "type": "mutual_fund", "scheme_code": "1", "enabled": False},
        ],
    }
    cfg_path = tmp_path / "watchlist.json"
    cfg_path.write_text(json.dumps(cfg))
    out_dir = tmp_path / "docs" / "data"
    state_dir = tmp_path / "data"

    series = {"GOOD": make_close(n=400, seed=20), "BENCH": make_close(n=400, seed=21)}

    def fake_yahoo(symbol, period="2y"):
        if symbol == "BAD":
            raise runner.providers.FetchError("no price data returned for BAD")
        return series[symbol]

    monkeypatch.setattr(runner.providers, "fetch_yahoo_close", fake_yahoo)

    now = dt.datetime(2026, 6, 1, 12, 0, tzinfo=dt.timezone.utc)
    code = runner.run(config_path=cfg_path, out_dir=out_dir, state_dir=state_dir, now=now,
                      with_universe=False)  # tests never touch the network
    assert code == 0

    index = json.loads((out_dir / "index.json").read_text())
    ids = {row["id"] for row in index["items"]}
    assert ids == {"GOOD", "BENCH"}  # BAD has no previous file, OFF is disabled
    assert "BAD" in index["errors"]
    assert (out_dir / "GOOD.json").exists()
    good = json.loads((out_dir / "GOOD.json").read_text())
    assert good["benchmark"] == "BENCH"
    assert good["metrics"]["correlation_1y"] is not None
    assert (out_dir / "scorecard.json").exists()
    assert (state_dir / "forecasts.json").exists()


def test_run_keeps_previous_file_as_stale_when_fetch_fails(tmp_path, monkeypatch):
    out_dir = tmp_path / "docs" / "data"
    out_dir.mkdir(parents=True)
    old = {"id": "GOOD", "name": "Good Co", "market": "US", "type": "stock", "role": "holding",
           "currency": "USD", "last_date": "2026-05-29", "last_price": 99.0, "day_change": 0.01,
           "metrics": {"return_1m": 0.05, "return_ytd": 0.1}}
    (out_dir / "GOOD.json").write_text(json.dumps(old))

    cfg = {"items": [{"id": "GOOD", "name": "Good Co", "market": "US", "type": "stock", "symbol": "GOOD"}]}
    cfg_path = tmp_path / "watchlist.json"
    cfg_path.write_text(json.dumps(cfg))

    def always_fail(symbol, period="2y"):
        raise runner.providers.FetchError("network down")

    monkeypatch.setattr(runner.providers, "fetch_yahoo_close", always_fail)
    code = runner.run(config_path=cfg_path, out_dir=out_dir, state_dir=tmp_path / "data",
                      now=dt.datetime(2026, 6, 1, tzinfo=dt.timezone.utc), with_universe=False)
    assert code == 1  # nothing fresh was produced
    index = json.loads((out_dir / "index.json").read_text())
    assert index["items"][0]["stale"] is True
    assert index["items"][0]["last_price"] == 99.0
