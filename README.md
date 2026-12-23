# Trading Bot (Upstox API v2 — SMA 9/21 Crossover)

An automated Node.js equity trading bot for NSE stocks powered by the **Upstox API v2**. It implements a **9/21 Simple Moving Average (SMA) crossover** strategy with built-in **paper trading mode**, daily risk-management guards, IST market-hours awareness, and **Telegram notifications**.

**Live Demo (Paper-Trading Simulator):** https://piyushkoushal2003-pk.github.io/Trading-Bot/

> **Disclaimer:** This project is for **educational and portfolio purposes only**. It is **not financial advice**. Automated trading carries real financial risk and is subject to broker terms and SEBI/exchange regulations. Always test in paper trading mode before considering live execution.

---

## Architecture

```mermaid
flowchart LR
    A["Upstox API v2<br/>(Historical Candles & Holdings)"] --> B["bot.js<br/>(SMA 9/21 Strategy)"]
    B --> C{"Risk & Mode Checks<br/>(IST Hours, Max Trades, Daily Loss)"}
    C -->|"PAPER_TRADING=true (default)"| D["Simulated Order &<br/>paperPositions State"]
    C -->|"Live Mode (--live)"| E["Upstox Order API"]
    D --> F["daily-state.json &<br/>trading-log.txt"]
    E --> F
    B --> G["alerts.js<br/>(Telegram Notifications)"]
    G --> H["Telegram Bot"]
```

---

## Features

- **Safe Paper Trading Mode (Default):** Simulates BUY/SELL orders and tracks virtual positions (`paperPositions`) across runs without touching real funds. Live execution requires explicitly setting `PAPER_TRADING=false` or passing `--live`.
- **SMA 9/21 Crossover Strategy:** Detects bullish (`BUY`), bearish (`SELL`), and `HOLD` signals using Upstox v2 daily historical candles (`/v2/historical-candle/:key/day/:to/:from`).
- **Risk Management Guards:**
  - Maximum capital allocation per trade (`maxAmountPerTrade`).
  - Maximum number of trades per IST calendar day (`maxTradesPerDay`).
  - Daily realized loss circuit breaker (`maxDailyLossAmount`).
  - Holdings check before selling (never places blind sell orders).
  - Average-price cost basis lookup on sells for accurate realized P&L tracking.
- **IST Timezone & Market-Hours Awareness:** Resets daily state on `Asia/Kolkata` calendar dates and blocks live orders outside Mon–Fri, `09:15–15:30 IST` (unless overridden with `--force`).
- **Telegram Alerts & Error Handling:** Sends run summaries and uncaught error alerts via Telegram (gracefully skips if Telegram env vars are omitted).
- **Unit Tested:** Core strategy, date, market-hours, and safety-mode helpers are tested with Node's built-in test runner (`node --test`).

---

## Project Structure

```text
Trading-Bot/
├── bot.js                # Main strategy runner, risk limits, paper/live execution
├── alerts.js             # Telegram alert helper & global crash handlers
├── Checkconnection.js    # Verifies Upstox profile & funds connection
├── getToken.js           # Interactive OAuth helper to generate daily access tokens
├── tests/
│   └── strategy.test.js  # Unit tests (node:test)
├── docs/                 # Interactive read-only GitHub Pages demo dashboard
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── .env.example          # Environment variable template (safe to commit)
├── .gitignore            # Excludes .env, node_modules, logs, and local state
├── package.json
└── LICENSE               # ISC License
```

---

## Getting Started

### Prerequisites

- **Node.js 18+** (uses built-in `node:test` for tests)
- An [Upstox Developer](https://account.upstox.com/developer/apps) app (required for live trading, token generation, and connection checks)
- *(Optional)* A Telegram bot token and chat ID for alerts

### Installation

```bash
git clone https://github.com/piyushkoushal2003-pk/Trading-Bot.git
cd Trading-Bot
npm install
```

### Environment Configuration

Copy the template and fill in your credentials locally (never commit `.env`):

```bash
cp .env.example .env
```

| Variable | Required | Description |
| --- | --- | --- |
| `UPSTOX_API_KEY` | For token helper | Upstox developer app API key |
| `UPSTOX_API_SECRET` | For token helper | Upstox developer app API secret |
| `UPSTOX_REDIRECT_URI` | For token helper | OAuth redirect URL configured in your Upstox app |
| `UPSTOX_ACCESS_TOKEN` | Live mode / check | Daily access token (expires ~3:30 AM IST) |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token from `@BotFather` for alerts |
| `TELEGRAM_CHAT_ID` | Optional | Target Telegram chat ID (leave blank to log locally) |
| `PAPER_TRADING` | Optional | Defaults to `true`. Set to `false` only for live orders |

---

## Usage

| Command | Description |
| --- | --- |
| `npm test` | Run unit tests for SMA, signals, IST helpers, and safety checks |
| `npm run paper` | Run the bot in simulated paper trading mode (safe anytime) |
| `npm start` | Run the bot using `PAPER_TRADING` env setting (defaults to paper) |
| `npm run token` | Generate a fresh daily Upstox access token via OAuth |
| `npm run check` | Test Upstox authentication and inspect profile/funds locally |

> Pass `--force` with `--live` only if you intentionally want to bypass the NSE market-hours guard (not recommended).

---

## Security Practices

- `.env`, `node_modules/`, `daily-state.json`, and `trading-log.txt` are excluded via `.gitignore`.
- No API keys, tokens, or account details are hardcoded in source files.
- Never share raw output from `npm run check` (contains account profile/funds) or `npm run token` (prints your access token).

---

## Roadmap

- Persist state and trade history in a database (SQLite/PostgreSQL) instead of local JSON files for cloud hosting.
- Add a historical backtesting script and lightweight web dashboard (read-only portfolio demo).
- Support configurable watchlists, risk limits, and SMA periods via environment or config file.
- Switch from `MARKET` orders to `LIMIT` orders with slippage protection and live LTP quotes.
- Migrate historical candle fetching to Upstox V3 endpoints.

---

## License

[ISC](LICENSE) © 2026 Piyush Koushal
