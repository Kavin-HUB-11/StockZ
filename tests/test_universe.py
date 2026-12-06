import pathlib
import tempfile
"""Offline tests for the full-market directory. Fixtures mirror the real file formats."""
import datetime as dt
import json

import numpy as np
import pandas as pd

from pipeline import universe

NASDAQ = """Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares
AAPL|Apple Inc. - Common Stock|Q|N|N|100|N|N
SPY|SPDR S&P 500 ETF Trust|P|N|N|100|Y|N
ZTEST|Test Co|Q|Y|N|100|N|N
BADCO|Bad Co|Q|N|D|100|N|N
File Creation Time: 1206202511:04|||||||
"""

OTHER = """ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol
BRK.B|Berkshire Hathaway Inc. Class B|N|BRK.B|N|100|N|BRK.B
IBM|International Business Machines|N|IBM|N|100|N|IBM
File Creation Time: 1206202511:04|||||||
"""

NSE = """SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE
RELIANCE,Reliance Industries Limited, EQ,29-NOV-1995,10,1,INE002A01018,10
TCS,Tata Consultancy Services Limited, EQ,25-AUG-2004,1,1,INE467B01029,1
SOMEBOND,Some Bond Co, BE,01-JAN-2020,10,1,INE000000001,10
"""

AMFI = """Scheme Code;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date
Open Ended Schemes ( Equity Scheme - Large Cap Fund )

119551;INF179K01VY2;-;Axis Bluechip Fund - Direct Plan - Growth;54.1234;06-Dec-2026
119552;-;-;Some Fund - Regular Plan;N.A.;06-Dec-2026
"""


def test_parse_nasdaq_skips_test_issues_footer_and_bad_status():
    rows = universe.parse_nasdaq_listed(NASDAQ)
    syms = [r["symbol"] for r in rows]
    assert syms == ["AAPL", "SPY"]
    spy = rows[1]
    assert spy["type"] == "etf" and spy["market"] == "US" and spy["currency"] == "USD"


def test_parse_other_listed_maps_dots_to_yahoo_dashes():
    rows = universe.parse_other_listed(OTHER)
    brk = next(r for r in rows if r["symbol"] == "BRK.B")
    assert brk["yahoo"] == "BRK-B"
    assert [r["symbol"] for r in rows] == ["BRK.B", "IBM"]


def test_parse_nse_keeps_equity_series_only_and_adds_suffix():
    rows = universe.parse_nse_equity(NSE)
    assert [r["symbol"] for r in rows] == ["RELIANCE", "TCS"]
    assert rows[0]["yahoo"] == "RELIANCE.NS"
    assert rows[0]["name"] == "Reliance Industries Limited"
    assert all(r["currency"] == "INR" for r in rows)


def test_parse_amfi_skips_headers_and_na_navs():
    rows = universe.parse_amfi(AMFI)
    assert len(rows) == 1
    fund = rows[0]
    assert fund["symbol"] == "119551"
    assert fund["nav"] == 54.1234
    assert fund["nav_date"] == "06-Dec-2026"
    assert fund["type"] == "mutual_fund"


def _series(n=300, start=100.0, seed=0):
    rng = np.random.default_rng(seed)
    p = start * np.exp(np.cumsum(rng.normal(0.0003, 0.01, n)))
    return pd.Series(p, index=pd.bdate_range(end="2026-06-01", periods=n))


def test_compute_row_fields_and_rounding():
    meta = {"symbol": "AAPL", "name": "Apple", "yahoo": "AAPL", "market": "US", "type": "stock", "currency": "USD"}
    close = _series(300)
    row = universe.compute_row(meta, close)
    assert set(row) == {"s", "n", "y", "m", "t", "c", "p", "d", "w", "mo", "ytd", "yr", "dt"}
    assert row["p"] == round(float(close.iloc[-1]), 4)
    assert row["d"] == round(float(close.iloc[-1] / close.iloc[-2] - 1), 4)
    assert row["yr"] is not None
    json.dumps(row)


def test_fetch_snapshots_batches_and_collects_results():
    symbols = [f"S{i}" for i in range(250)]
    calls = []

    def fake(batch):
        calls.append(len(batch))
        return {s: _series(60, seed=i) for i, s in enumerate(batch) if s != "S5"}

    prices, errors = universe.fetch_snapshots(symbols, downloader=fake, sleep=0)
    assert calls == [100, 100, 50]
    assert "S5" not in prices and "S6" in prices
    assert errors == {}


def test_fetch_snapshots_retries_then_records_error():
    def boom(batch):
        raise RuntimeError("rate limited")

    prices, errors = universe.fetch_snapshots(["A", "B"], downloader=boom, sleep=0)
    assert prices == {}
    assert "batch 1" in errors


def test_build_writes_universe_and_falls_back_to_previous(tmp_path):
    sources = {
        "nasdaq": ("n", lambda _t: universe.parse_nasdaq_listed(NASDAQ)),
        "nse": ("n", lambda _t: universe.parse_nse_equity(NSE)),
        "amfi": ("n", lambda _t: universe.parse_amfi(AMFI)),
    }
    # Patch the network fetch so every "url" returns empty text; parsers are provided directly.
    original_get = universe._get
    universe._get = lambda url: ""
    try:
        def downloader(batch):
            return {s: _series(300, seed=i) for i, s in enumerate(batch) if s != "TCS.NS"}

        now = dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc)
        result = universe.build(tmp_path, now, sources=sources, downloader=downloader, sleep=0)
        assert result["ok"] is True
        data = json.loads((tmp_path / "universe.json").read_text())
        symbols = {(r["s"], r["m"]) for r in data["rows"]}
        assert ("AAPL", "US") in symbols and ("RELIANCE", "IN") in symbols
        assert ("119551", "IN") in symbols  # fund row present with NAV
        assert ("TCS", "IN") not in symbols  # no price, no previous record

        # Second run where AAPL fails: previous row is kept and flagged stale.
        def downloader2(batch):
            return {s: _series(300, seed=i) for i, s in enumerate(batch) if s != "AAPL"}

        universe.build(tmp_path, now, sources=sources, downloader=downloader2, sleep=0)
        data2 = json.loads((tmp_path / "universe.json").read_text())
        aapl = next(r for r in data2["rows"] if r["s"] == "AAPL")
        assert aapl.get("stale") is True
        assert data2["stale"] >= 1
    finally:
        universe._get = original_get


def test_build_keeps_previous_file_when_directory_empty(tmp_path):
    (tmp_path / "universe.json").write_text('{"rows": [{"s": "OLD"}]}')
    empty = {"nasdaq": ("n", lambda _t: [])}
    original_get = universe._get
    universe._get = lambda url: ""
    try:
        result = universe.build(tmp_path, dt.datetime.now(dt.timezone.utc), sources=empty,
                                downloader=lambda b: {}, sleep=0)
    finally:
        universe._get = original_get
    assert result["ok"] is False
    assert json.loads((tmp_path / "universe.json").read_text())["rows"][0]["s"] == "OLD"


def test_empty_source_reports_what_was_received():
    original_get = universe._get
    universe._get = lambda url: "<html>Access denied</html>"
    try:
        rows, errors = universe.fetch_directory({"amfi": ("u", universe.parse_amfi)})
    finally:
        universe._get = original_get
    assert rows == []
    assert "amfi" in errors
    assert "Access denied" in errors["amfi"]


def test_trend_time_budget_stops_early_and_records_it():
    calls = []

    def fake(batch):
        calls.append(len(batch))
        return {}

    symbols = [f"S{i}" for i in range(500)]
    prices, errors = universe.fetch_snapshots(symbols, downloader=fake, sleep=0, budget_seconds=-1)
    assert calls == []  # budget already spent: no downloads at all
    assert "time budget" in errors
    assert prices == {}


def test_stops_after_three_empty_batches():
    calls = []

    def refused(batch):
        calls.append(len(batch))
        return {}

    symbols = [f"S{i}" for i in range(2000)]  # 20 batches
    prices, errors = universe.fetch_snapshots(symbols, downloader=refused, sleep=0)
    assert len(calls) == 3
    assert "yahoo" in errors
    assert prices == {}


def test_special_share_classes_are_skipped():
    rows = universe.parse_other_listed(
        "ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol\n"
        "BAC$M|Bank of America Pref|N|BAC$M|N|100|N|BAC$M\n"
        "IBM|International Business Machines|N|IBM|N|100|N|IBM\n")
    seen = []

    def record(batch):
        seen.extend(batch)
        return {}

    original_get = universe._get
    universe._get = lambda url: ""
    try:
        universe.build(pathlib.Path(tempfile.mkdtemp()), dt.datetime.now(dt.timezone.utc),
                       sources={"other": ("n", lambda _t: rows)}, downloader=record, sleep=0)
    finally:
        universe._get = original_get
    assert "BAC$M" not in seen and "IBM" in seen


AMFI_NEW = """Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date
Open Ended Schemes ( Equity Scheme - Flexi Cap Fund )

122639;INF769K01010;-;Parag Parikh Flexi Cap Fund - Direct Plan - Growth;Direct;Growth;85.4321;05-Dec-2026
122640;-;-;Parag Parikh Flexi Cap Fund - Regular Plan - Growth;Regular;Growth;N.A.;05-Dec-2026
"""


def test_parse_amfi_new_format_with_plan_and_option_columns():
    rows = universe.parse_amfi(AMFI_NEW)
    assert len(rows) == 1
    fund = rows[0]
    assert fund["symbol"] == "122639"
    assert fund["name"] == "Parag Parikh Flexi Cap Fund - Direct Plan - Growth"
    assert fund["nav"] == 85.4321
    assert fund["nav_date"] == "05-Dec-2026"


def test_parse_amfi_old_format_still_works():
    rows = universe.parse_amfi(AMFI)
    assert [r["symbol"] for r in rows] == ["119551"]
