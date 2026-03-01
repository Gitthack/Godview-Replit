# Binance Futures Signal Watcher + Paper Trader

## Overview
This project is a real-time web application for monitoring Binance USDT-M perpetual futures. It identifies top 24-hour movers, calculates trading signals using technical indicators, and provides a comprehensive paper trading simulation environment. The application fetches and caches market data from Binance's public API, offering an interactive dashboard with candlestick charts, automated signal-based paper trading, and strategy optimization tools. Its primary goal is to provide a robust platform for simulating and backtesting trading strategies without financial risk.

## User Preferences
Preferred communication style: Simple, everyday language.

## System Architecture
### Frontend
-   **Framework**: React with TypeScript and Vite.
-   **State Management**: TanStack React Query for server state and caching.
-   **UI Components**: shadcn/ui (Radix UI, Tailwind CSS) for a dark trading theme.
-   **Charts**: TradingView lightweight-charts for candlestick visualization.
-   **Pages**: Watchlist, Paper Trading accounts, Daily P&L Dashboard, Strategy Optimizer Pro, Auto Deploy Dashboard, Price Audit.

### Backend
-   **Runtime**: Node.js with Express 5, TypeScript.
-   **API Design**: RESTful endpoints.
-   **Data Flow**: Proxies all Binance API requests for rate limiting and caching.
-   **Core Modules**: Handles Binance API interaction, technical indicator calculations, paper trading engine (including Exit Plan logic), TTL-based caching, and rate limiting.

### Signal Logic
Trading signals are based on 30-minute candles, using structure compression, EMA alignment, volume confirmation, and RSI for classification (GRAY, GREEN, YELLOW, RED).

### Regime Classification System
Symbols are categorized into `PRE_PUMP`, `CONTINUATION`, or `PARABOLIC` based on RSI, price deviation from EMA, volume, and recent price action to guide entry and risk management.

### Paper Trading Exit Plans (InTeL v2, Short Lab)
Sophisticated exit strategies with cost-aware gates, including:
-   Multiple profit-taking levels (TP1, TP2, Runner).
-   Stall exit conditions.
-   Dynamic stop-loss.
-   Minimum close notional to prevent dust trades.

### Exit Guard System (`server/guards/exitGuard.ts`)
Shared guardrails for paper trading (InTeL v2 + Short Lab only), ensuring:
-   **Unified Dedup**: Single `tryClose()` function for ALL close paths (TP1, TP2, STOP, RUNNER, OVERHEAT, TIME, STALL_FULL, DUST). Dedup key is `${positionId}:EXIT:${5s_bucket}` — any close attempt locks the position for 5s regardless of action type.
-   **Complete Coverage**: Every close path calls `tryClose()` before executing, including stop-loss, stall full exits, and dust cleanup after partial closes.
-   **Approval Key System (paper-v2)**: After `tryClose()` passes, callers generate an approval key via `approveClose()` and pass it to `closePositionPartial()`/`closePositionFull()`. These methods call `consumeApproval()` — if no valid key, the close is blocked with `BYPASS_CLOSE_BLOCKED` logged to JSONL. Keys auto-expire after 10s.
-   **TP1 Pre-Check**: `tpMovePct` is computed before calling guard. If < `MIN_TP1_MOVE_PCT` (0.6%), TP1 is skipped entirely (no guard call, no log spam). Throttled debug log every 5 minutes.
-   **Entry Missing Guard**: If `entryPrice <= 0`, all partial exits are blocked for the position.
-   **Cost-Aware Gate**: Blocks unprofitable partial closes (profit < 3x estimated cost). Only applies to TP1/TP2/STALL actions.
-   **Slippage Guard**: Triggers symbol blacklisting (48h) for excessive slippage (entry >0.30%, exit >0.50%). Uses `Math.abs(slippagePct)` consistently.
-   **Cooldown**: 30-minute cooldown after losing trades.

### Slippage Measurement
Paper-V2 now uses `getExecutionPrice()` from `server/binance.ts` for all opens/closes, producing real slippage from order book simulation. Both `closePositionPartial` and `closePositionFull` take a `decisionPrice` (mark at time of decision) and compute `fillPrice` via order book, logging both. All slippage values are normalized to absolute values before logging and blacklist checks.

### Position Status & Exit Flags
Positions now include `status` ("OPEN"|"CLOSING"|"CLOSED"), `closedAt` timestamp, and `exitFlags` (didSTOP, didTP1, didTP2, didRUNNER, didOVERHEAT, didSTALL, didTIME, didDUST). On full close, `qtyRemaining` is set to 0, `status` to "CLOSED", and the appropriate exit flag is set. The `processExitPlan()` guard at entry checks `status === "CLOSED" || exitFlags?.didSTOP` and refuses to process further exits, preventing repeated stop-loss closes for the same position.

### Unified Close Router (`requestClose()`)
Both paper-v2 and shortlab have a `requestClose()` method that ALL close paths must pass through before executing. It enforces:
-   **Terminal state machine**: Blocks if `status != "OPEN"` or `qtyRemaining <= 0`.
-   **didSTOP blocks all**: If `didSTOP=true`, no further exits allowed.
-   **STALL once-only**: If `didSTALL=true`, no more STALL exits.
-   **RUNNER once-only**: `didRUNNER` flag prevents re-firing; shortlab adds 5-bar cooldown.
-   **Missing positionId**: Blocks and logs `MISSING_POSITION_ID_CLOSE_BLOCKED` if position has no id.
-   **positionId in reasons**: All close reason strings include `[positionId]` for traceability.
-   STOP loss sets `status="CLOSING"` immediately before submitting close, then `closePositionFull` sets `status="CLOSED"`, `qtyRemaining=0`, `didSTOP=true`.

### Structured Trade Logging (`server/guards/tradeLogger.ts`)
All trade events are logged to `logs/trades.jsonl` with fields including: `schemaVersion` (2), `engineVersion` ("v2"), `entryPrice`, `entryMark`, `partialNotionalUsd`, `tpMovePct`, `expectedProfitUsd`, `estimatedCostUsd`, `slippagePct`, `mark` (decisionMark), `price` (fillPrice), `cashDeltaUsd` (cash flow: negative on OPEN, positive on CLOSE).

### Log Rotation & Reporting
-   **Split Script** (`server/scripts/splitTradesLog.ts`): Separates legacy spam (_BLOCKED, HARNESS_) from clean trade entries. Run: `npx tsx server/scripts/splitTradesLog.ts`.
-   **Rotate Script** (`server/utils/logRotate.ts`): Archives trades.jsonl if over 500KB or contains legacy markers. Run: `npx tsx server/utils/logRotate.ts`.
-   **Clean Reads**: `readRecentLogs()` and `readAllCleanLogs()` prefer `logs/trades_current.jsonl` if it exists, otherwise filter `logs/trades.jsonl` to exclude `_BLOCKED` and `HARNESS_` entries.
-   **Archive Structure**: `logs/archive/trades_legacy.jsonl`, `logs/archive/trades_by_day/YYYY-MM-DD.jsonl`.

### Data Refresh Strategy
Aggressive caching and polling for market data, with varying refresh rates for top movers, klines, mark prices, and signals.

### Database
-   **ORM**: Drizzle ORM for PostgreSQL.
-   **Usage**: Primarily for `equity_snapshots` for P&L calculations; paper trading state is in-memory.

### Daily P&L Dashboard
Real-time monitoring of paper trading accounts, providing P&L, return %, equity curves, drawdown, and risk alerts. Includes a monthly summary view with reconciliation: `explainedDelta = cashDelta + unrealizedDelta`, where `cashDelta = cashEnd - cashStart` and `unrealizedDelta = unrealizedEnd - unrealizedStart` (both from snapshots + live engine). For current month, uses live engine equity/cash. `REPORT_VERSION = "recon-v3"`. Open positions count and unrealized P&L pulled from live engine state (`getState().positions`).

### Strategy Optimizer Pro
A two-stage optimization system for LONG/SHORT strategies with anti-overfitting mechanisms:
-   **Two-Stage Optimization**: Quick screening followed by full backtest of refined candidates.
-   **Anti-Overfitting**: Holdout validation, robustness testing via parameter perturbation, and validation thresholds.
-   **Cost Model**: Incorporates fees, dynamic slippage, and funding rates.
-   **Price Modes**: Supports "Next Open" (default) and "Mark Price" for backtesting.
-   **Validation & Deployment**: Recommends strategies as DEPLOY, REVIEW, or REJECT based on thresholds.
-   **Hard Guard Validation System**: Post-optimization filter with rules (H1-H10) to detect suspicious results and ensure data integrity.

### Auto Deploy Dashboard
Automates deployment of validated strategies from the optimizer to paper trading, based on predefined eligibility thresholds.

### Price Audit System
Compares internal cached prices against live Binance API prices, flagging discrepancies and implementing safety guards. Includes a two-stage API design for instant snapshots and background audit jobs.

### Price Protection Systems
Three layers of protection against corrupt P&L:
1.  **Last Known Real Prices Cache**: Fallback to last known good prices on API failure.
2.  **Smart Fallback Generator**: Prioritizes cached real data for mock generation.
3.  **Price Sanity Checks**: Rejects excessively divergent mark prices in paper trading.

### Telegram Notifications (`server/telegram.ts`, `server/notify.ts`)
Open-position alerts sent to Telegram when paper-v2 or Short Lab opens a new trade.
-   **Client**: `server/telegram.ts` — `sendTelegramMessage(text)` using built-in `fetch`, HTML parse mode.
-   **Service**: `server/notify.ts` — `notifyOpenPosition(payload)` and `notifyClosePosition(payload)` with 24h in-memory dedup (keyed by tradeId or composite key), exponential-backoff retry (3 attempts: 0.5s/1s/2s), and configurable via env vars.
-   **Hooks**: Called at end of `openPosition()` in `server/paper-v2.ts` and `server/shortlab.ts`. Failures are caught and never crash the main flow.
-   **Close Hooks**: Called at end of `closePositionPartial()`, `closePositionFull()` in paper-v2.ts, and `closePosition()` in shortlab.ts.
-   **Debug**: `POST /debug/notify-open` endpoint for manual testing (only when `TELEGRAM_ENABLED=true`).
-   **Env Vars**: `TELEGRAM_ENABLED`, `TELEGRAM_BOT_TOKEN` (secret), `TELEGRAM_CHAT_ID`, `TELEGRAM_PREFIX`, `TELEGRAM_NOTIFY_OPEN`, `TELEGRAM_NOTIFY_CLOSE`.

### Build System
-   **Development**: `tsx` with Vite.
-   **Production**: Custom build script using esbuild (server) and Vite (client).

## External Dependencies
-   **Binance API**: `/fapi/v1/ticker/24hr`, `/fapi/v1/exchangeInfo`, `/fapi/v1/klines`, `/fapi/v1/premiumIndex`. Configurable via `BINANCE_BASE_URL`.
-   **PostgreSQL**: Accessed via `DATABASE_URL` with Drizzle ORM and `pg` driver.
-   **Frontend Libraries**: TradingView lightweight-charts (CDN), Radix UI, Lucide React.