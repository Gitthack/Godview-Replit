# Binance Futures Signal Watcher + Paper Trader

## Overview

A real-time web application designed to monitor Binance USDT-M perpetual futures contracts, identify top 24-hour movers, calculate trading signals using technical indicators, and provide a comprehensive paper trading simulation environment. The application fetches market data from Binance's public API, caches it server-side, and presents an interactive dashboard with candlestick charts, automated signal-based paper trading, and strategy optimization tools. The project aims to offer a robust platform for simulating and backtesting trading strategies without real financial risk.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend
-   **Framework**: React with TypeScript and Vite
-   **Routing**: Wouter
-   **State Management**: TanStack React Query for server state and caching
-   **UI Components**: shadcn/ui built on Radix UI, styled with Tailwind CSS (dark trading theme)
-   **Charts**: TradingView lightweight-charts (CDN) for candlestick visualization
-   **Typography**: Inter (sans-serif) and JetBrains Mono (monospace)

The frontend features pages for Watchlist, multiple Paper Trading accounts (InTeL, Paper Ready, Paper Bi, Short Lab), Daily P&L Dashboard, Strategy Optimizer, Strategy Optimizer Pro, Auto Deploy Dashboard, and Price Audit. Common UI components like `PageContainer`, `PageHeader`, and `StatCard` ensure consistency.

### Backend
-   **Runtime**: Node.js with Express 5
-   **Language**: TypeScript compiled with `tsx`
-   **API Design**: RESTful endpoints under `/api/*`
-   **Data Flow**: All Binance API requests are proxied through the backend for rate limiting and caching.
-   **Key Modules**: `binance.ts` (Binance API interaction), `indicators.ts` (technical calculations), `paper.ts` (paper trading engine with Exit Plan logic), `cache.ts` (TTL-based caching), `queue.ts` (rate limiting), and `config.ts`.

### Signal Logic
Trading signals are calculated on 30-minute candles based on:
-   **GRAY**: No signal/insufficient data
-   **GREEN (Ready)**: Structure compression + EMA alignment
-   **YELLOW (Confirm)**: Green conditions + volume confirmation
-   **RED (Overheat)**: RSI > 75 or price too far from EMA20, triggering position close.

### Regime Classification System
Symbols are classified into `PRE_PUMP`, `CONTINUATION`, or `PARABOLIC` regimes based on RSI, price deviation from EMA, volume, and recent price action. This system dictates entry conditions and risk management.

### Continuation Watch State Machine
Manages entry into `CONTINUATION` regime trades by detecting retests of EMA20 and subsequent reclaim with volume, triggering an entry after confirmation.

### Exit Plan Module
A sophisticated exit strategy for paper trading positions, including:
-   **TP1 (50%)**: Profit taking near peak.
-   **TP2 (30%)**: Profit taking on EMA20 retest bounce.
-   **Runner (20%)**: Trailed by EMA10.
-   **Stall Exit (50%)**: If price closes below EMA20 for an extended period with profit.
-   **Stop Loss**: Dynamic, based on entry and average amplitude.

### Data Refresh Strategy
-   Top movers: Backend refreshes every 60s, frontend polls every 8s.
-   Kline data: Cached for 5 min, chart modals refresh every 15s.
-   Mark prices: Updated every 5s for P&L.
-   Position klines: Dedicated interval every 10s.
-   Signal cooldown: 30s minimum per symbol.

### Database
-   **ORM**: Drizzle ORM for PostgreSQL.
-   **Schema**: Defined in `shared/schema.ts` with Zod validation.
-   **Current Use**: Primarily for `equity_snapshots` (every 30s) for P&L calculations; paper trading state is in-memory.

### Daily P&L Dashboard
Monitors all paper trading accounts in real-time, providing metrics like Today P&L, Return %, Intraday Equity Curve, Drawdown, Notional, Leverage, Concentration, Trade Quality, Top Winners/Losers, and Risk Alerts for drawdowns, consecutive losses, and fees.

### Strategy Optimizer
Provides walk-forward parameter optimization for LONG and SHORT strategies with SSE streaming for progress updates. It includes configurable options for strategy side, data days, symbols, parameter sets, and walk-forward settings. Position sizing can be based on risk percentage or fixed margin. Trades are recorded, and a scoring formula (`returnPct - 1.5*maxDD + 0.2*log(trades) - 0.8*feesRatio`) ranks strategy performance.

**Quick Mode Toggle:**
- Quick Mode (default): 60 days / 15 symbols / 20 candidates for fast iterations
- Full Mode: 180 days / 30 symbols / 80 candidates for comprehensive analysis

**Performance Optimizations:**
- Disk caching for klines with gzip compression (6-hour TTL) in `/data/klines_cache/`
- Token bucket rate limiter (10 tokens, 20 req/sec refill) with 429 backoff and exponential retry
- Background polling pause/resume during optimizer runs to prevent rate limit conflicts
- Real-time stats streaming via SSE: cache hits, disk hits, API fetches, 429 retries, avg fetch time
- Results streamed per-candidate as they complete for immediate feedback

**Diagnostics System:**
- Data Health panel shows LIVE/FALLBACK data source, Binance base URL, cached prices, and time drift
- Per-symbol diagnostics tracking: bars count, signal count, skip reasons
- "Why 0 Trades?" explanation panel when all results have zero trades
- Signal counting uses sampling (every ~48 bars) to avoid O(n²) complexity
- Paginated kline fetching (1500 bars/page) with rate limiting for multi-day historical data
- Stats panel shows cache performance metrics during optimization

### Strategy Optimizer Pro
A two-stage optimization system with anti-overfitting validation and comprehensive cost modeling. Located at `/optimizer_pro`.

**Two-Stage Optimization:**
- Stage 1: Quick screening of 30 candidates using simplified scoring
- Stage 2: Full backtest of 60 refined candidates from top 8 Stage 1 results

**Anti-Overfitting Mechanisms:**
- **Holdout Validation**: 20% data split for out-of-sample testing
- **Robustness Testing**: ±10% parameter perturbation to verify stability
- **Validation Thresholds**: Min trades, max drawdown, min win rate, min score, max fees ratio

**Cost Model:**
- **Fees**: Configurable fee rate (default 0.04%)
- **Dynamic Slippage**: `slippage = base_bps + k * (ATR / price)` for realistic execution costs
- **Funding Rates**: Historical or approximate mode for 8-hour funding intervals

**Price Modes:**
- **Next Open**: Uses next candle's open price for entry/exit (default, avoids look-ahead bias)
- **Mark Price**: Approximated as (high + low + close) / 3 for backtesting

**Validation & Deployment:**
- **Recommendation Logic**: DEPLOY (all thresholds passed), REVIEW (partial pass), REJECT
- **Auto-Deploy Gate**: Strategies must pass all validation thresholds before deployment to paper trading only
- **Deployed strategies saved to `/data/deployed_strategy.json`**

**Hard Guard Validation System:**
A post-optimization filter that separates suspicious results from legitimate ones. Implemented in `server/sanity-hard.ts`.

*Validation Rules (H1-H10):*
- **H1 (Price Range)**: Candle prices must be positive with high ≥ low
- **H2 (Time Travel)**: Entry and exit times must be chronologically valid
- **H3 (Data Sufficiency)**: Minimum 60 bars required for valid backtest
- **H4 (Fee Sanity)**: Fees must be positive when trades exist
- **H5 (Win Rate)**: Win rate must be between 5% and 95%
- **H6 (Return vs DD)**: Return should not exceed 5x the max drawdown
- **H7 (Profit Factor)**: Profit factor capped at 10 to detect outliers
- **H8 (Daily Return)**: Max daily return capped at 20% to detect anomalies
- **H9 (Conservative Matching)**: Slippage must not exceed 50 bps
- **H10 (Live Price)**: Requires valid live mark price from Binance

*UI Integration:*
- Hard Guard Stats summary shows passed/flagged counts
- Flagged Results section (collapsed by default) displays suspicious strategies
- Result detail drawer shows Hard Guard status with rule violations

**API Endpoints:**
- `POST /api/optimizer_pro/start` - Start optimization job
- `GET /api/optimizer_pro/status/:jobId` - Get job status
- `GET /api/optimizer_pro/stream/:jobId` - SSE stream for progress/results
- `POST /api/optimizer_pro/deploy/:jobId` - Deploy validated strategy
- `GET /api/optimizer_pro/deployed` - Get currently deployed strategy

### Auto Deploy Dashboard
Automates strategy deployment for InTeL paper trading based on optimizer results. It evaluates optimizer winners every 60 seconds (when enabled) and deploys strategies that meet predefined eligibility thresholds (min win rate, min trades, max drawdown, max fees ratio, min score). Includes version tracking and deployment history.

### Price Audit System
Compares internal cached prices against live Binance API prices in real-time. Displays differences in basis points and flags discrepancies such as `PRICE_MISMATCH`, `OUT_OF_SPREAD`, and `INVALID_PRICE_ZERO`. A safety guard system logs and intervenes if price differences exceed a threshold, using live Binance prices.

### Comprehensive Audit API (Two-Stage Design)
A backend audit system for debugging "perpetual price mismatch causing inflated profit" issues. Uses a two-stage design for instant responses.

**Endpoints:**
- `GET /api/audit` - Returns cached snapshot instantly (<100ms), never times out
- `POST /api/audit/run?top=10&klineLimit=200` - Triggers background audit job
- `GET /api/audit/progress?jobId=...` - Returns progress % and last 30 log lines
- `GET /api/audit/stream?jobId=...` - SSE stream for real-time progress

**GET /api/audit Response:**
```json
{
  "meta": { "appVersion", "env", "binanceBaseUrl", "market", "interval", "serverTimeMs" },
  "lastUpdatedMs": 1234567890,
  "status": "ready" | "running" | "no_snapshot",
  "snapshot": { ... },
  "warningsSummary": { "total": 5, "byType": { "not_perp": 2, "kline_stale": 3 } }
}
```

**Snapshot Data (per symbol):**
- `contract`: contractType, pair, marginAsset, status
- `futures`: markPrice, lastPrice, indexPrice, timeMs
- `kline`: lastClose, lastCloseTimeMs, barsReturned, interval
- `diff`: last_vs_mark_pct, last_vs_kline_pct, mark_vs_kline_pct
- `funding`: fundingRate, nextFundingTimeMs
- `latencyMs`: premiumIndex, ticker24h, klines, total
- `warnings`: Array of issues

**Warning Thresholds:**
- `last_vs_mark_pct > 0.8%` → "last_mark_diverge"
- `last_vs_kline_pct > 1.2%` → "last_kline_diverge"
- `kline closeTime > 35 min stale` → "kline_stale"
- `barsReturned < 50` → "kline_too_few"
- `contractType !== "PERPETUAL"` → "not_perp"
- `status !== "TRADING"` → "not_trading"
- `markPrice = 0` → "mark_price_unavailable"
- `markPrice = 0 && lastPrice = 0` → "price_unavailable"
- `klineClose = 0` → "kline_unavailable"

**Parameters:**
- `top`: Number of symbols (default 10, max 30)
- `klineLimit`: Klines per symbol (default 200, max 500)

**Performance:**
- exchangeInfo cached 30 minutes
- All requests have 8s timeout with 2 retry max
- Snapshot persisted to `./data/audit_snapshot.json`

### Price Protection Systems
Three layers of protection against corrupt P&L from invalid prices:
1. **Last Known Real Prices Cache** (`lastKnownRealPrices`, `lastKnownRealKlines`): When Binance API fails, fallback data uses the last successfully fetched real prices instead of arbitrary defaults.
2. **Smart Fallback Generator**: Mock data generators prefer cached real data; only generate synthetic prices when absolutely necessary, with clear error logging.
3. **Price Sanity Checks**: Paper trading engine rejects mark prices that differ from entry price by more than 500%, preventing corrupt P&L calculations from mock data mishaps.

Account reset functionality is available on all paper trading pages (InTeL, Paper Ready, Paper Bi, Short Lab) to clear trade history and start fresh.

### Build System
-   **Development**: `tsx` for TypeScript execution with Vite dev server.
-   **Production**: Custom build script using esbuild for the server and Vite for the client.

## External Dependencies

### Binance API Integration
-   **Endpoints Used**: `/fapi/v1/ticker/24hr`, `/fapi/v1/exchangeInfo`, `/fapi/v1/klines`, `/fapi/v1/premiumIndex`.
-   **Configuration**: `BINANCE_BASE_URL` environment variable.
-   **Rate Limiting**: Built-in queue limits kline requests to 5/second.

### Database
-   PostgreSQL via `DATABASE_URL` environment variable.
-   Drizzle ORM with `pg` driver.

### Frontend Libraries
-   TradingView lightweight-charts (CDN).
-   Radix UI primitives.
-   Lucide React for icons.