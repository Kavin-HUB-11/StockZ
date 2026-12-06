# Trend Tracker

A free, personal stock and mutual fund tracker for US and Indian markets. It runs on GitHub Pages, updates itself on weekdays with GitHub Actions, and installs on your phone as an app. It teaches as it goes: each holding gets plain-English lessons from its own history, and forecasts come as ranges that are graded against what actually happened.

It is a learning tool, not investment advice.

## What you get

- **Search every market.** One search box covers every listed US stock and ETF (Nasdaq and NYSE), every NSE equity, and every AMFI mutual fund scheme, thousands of listings, updated daily. Results rank exact symbol matches first, then name matches. Filter by US, India or Funds, and sort by 1D, 1W, 1M or YTD.
- **Trends for everything.** Each listing shows its last price, 1-day, 1-week, 1-month, year-to-date and 1-year return. Mutual funds show their latest NAV. Movers today lists the biggest gainers and losers.
- **Watchlist** for your tracked holdings, with sparklines, the detail view, forecasts and lessons.
- **Detail view** per holding: price chart with 50-day and 200-day averages, a 1M / 3M / 1Y / 2Y range toggle, and key numbers (returns, volatility, drawdown, correlation with the benchmark).
- **Learn tab**: lessons generated from each item's own numbers, such as how bumpy it is, why losses and recoveries are not symmetric, and how closely it tracks the market.
- **Forecasts tab**: a 1-month and 3-month range for each item, plus a backtest showing how often that range held in the past. It also compares a "flat" guess (tomorrow equals today) against a "trend" guess. A scorecard grades every stored forecast once its date passes.
- **Phone app**: open the page in your phone's browser and use "Add to Home Screen". It works offline for the app shell.

## Architecture (all free)

| Part | Where it runs | Cost |
|---|---|---|
| Data pipeline (`pipeline/`) | GitHub Actions, twice per weekday | Free (public repo) |
| Static site (`docs/`) | GitHub Pages, HTTPS | Free |
| Price data | Yahoo via `yfinance` (stocks, ETFs, indices), AMFI NAVs via mfapi.in (Indian mutual funds) | Free |

Nothing needs a server. The pipeline writes JSON files into `docs/data/`, and the page reads them.

## Setup (about 15 minutes)

1. **Create a public GitHub repo** and push this folder to it.
2. **Enable Pages:** Settings → Pages → Build and deployment → Source: "Deploy from a branch" → Branch: `main`, folder: `/docs`. Your site will be at `https://<your-username>.github.io/<repo-name>/`.
3. **Allow the workflow to commit:** Settings → Actions → General → Workflow permissions → "Read and write permissions". The workflow file already requests `contents: write`, but some accounts still need this setting.
4. **Run the first update:** Actions → "Update market data" → Run workflow. When it finishes, the page will have data.
5. **Install on your phone:** open the URL in Safari (iPhone) or Chrome (Android), then use Share → "Add to Home Screen" or the browser's install option.

## Running locally

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python -m pytest -q          # offline tests, no network needed
python -m pipeline.run       # fetches live data and writes docs/data/
python -m http.server -d docs 8000   # then open http://localhost:8000
```

## Adding or removing holdings

Edit `config/watchlist.json`. Each item needs:

- `id`: letters, digits, `_` or `-` only (it becomes a file name).
- `name`: shown in the app.
- `market`: `US` or `IN`.
- `type`: `stock`, `etf`, `index` or `mutual_fund`.
- `symbol` (stocks, ETFs and indices): the Yahoo ticker. US stocks use plain symbols (`AAPL`). Indian NSE stocks add `.NS` (`RELIANCE.NS`). The Nifty 50 index is `^NSEI`.
- `scheme_code` (mutual funds): the AMFI scheme code. Find it on the AMFI website or at mfapi.in by searching the fund's name. Set `"enabled": true` once it is filled in. The shipped example is disabled until you add a real code.
- `role`: optional. Use `"benchmark"` for items used for comparison only.

The config is validated on every run, so a typo fails early with a clear message.

## Privacy

GitHub Pages sites are public. Everything in `docs/data/` is visible to anyone with the URL. That is why the config holds only **tickers and names**. Do not add quantities, purchase prices, account details or anything else about what you own. The app has no login, so it is not built to protect private data.

## Honest limits

- **Full charts are for tracked holdings.** Every listing has trend numbers, but a 1-year daily chart, forecast and lessons are computed only for items in `config/watchlist.json`. Charting all 15,000 listings daily would make the repo and the job far too heavy for a free setup. To track any listing, the app shows the exact snippet to add.
- **Mutual funds show the latest NAV only.** Trends for funds would need one history request per scheme, which is too slow for the free job. Tracked funds (via `scheme_code`) still get full history.
- **The first full run takes longer.** Fetching trends for every stock and ETF symbol (several thousand) typically takes 10 to 25 minutes in batches. The job has a 120-minute limit.

- **Free data is not guaranteed.** Yahoo's unofficial endpoints can change or rate-limit, and Yahoo's terms restrict some uses. Check the current terms for your use. If a source fails, the app keeps the last good data and marks it stale.
- **Delays.** Data is end-of-day, not live. Each run reads closing values, so the app is up to one run behind the market.
- **Forecasts are not predictions.** A volatility band describes how much the past suggests a price could move. The backtests show how often that band held and whether the trend guess beat the flat guess. In practice the flat guess is hard to beat, which is the main lesson the scorecard teaches.
- **Overlapping backtest windows** are not independent, so their results are a rough guide, not statistical proof.
- **Holidays.** Indian and US market holidays differ. Scorecard target dates use business days, so they can be off by a day around holidays. Grading uses the last close on or before the target date.
- **Mutual fund NAVs** come once per day, so their charts have one point per trading day.
- **Scheduled runs can be late.** GitHub may delay scheduled workflows by several minutes, and in quiet public repos it can pause them. If updates stop, run the workflow manually from the Actions tab.

## Updating the app

Change any file in `docs/` and push. For the app shell (HTML, CSS, JS), bump `SHELL_VERSION` in `docs/sw.js` so phones fetch the new version instead of the cached one.

## Project layout

```
config/watchlist.json        the list of holdings (tickers only)
pipeline/providers.py        Yahoo and AMFI data fetching
pipeline/metrics.py          returns, volatility, drawdown, averages, correlation
pipeline/forecast.py         volatility bands, flat and trend guesses, backtests
pipeline/lessons.py          plain-English lessons from each item's numbers
pipeline/scorecard.py        stores, grades and summarises past forecasts
pipeline/universe.py         full market directory and batch trends for search
pipeline/run.py              entry point: fetch, compute, write JSON
tests/test_pipeline.py       offline tests with synthetic data
docs/                        the static site and PWA (served by GitHub Pages)
data/forecasts.json          working state for the scorecard (committed)
.github/workflows/           the scheduled update job
```
