# Binance Futures Signal Watcher + Paper Trader

## Overview

A real-time web application that monitors Binance USDT-M perpetual futures contracts, displays the top 24h movers, calculates trading signals based on technical indicators, and provides a paper trading simulation environment. The app fetches market data from Binance's public API, caches it server-side, and presents an interactive dashboard with candlestick charts and automated signal-based paper trading.

**Important Disclaimers:**
- This is a simulation/paper trading system - no real orders are placed
- Data comes from Binance public API for display and strategy simulation only

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend Architecture
- **Framework**: React with TypeScript, bundled via Vite
- **Routing**: Wouter for lightweight client-side routing
- **State Management**: TanStack React Query for server state and caching
- **UI Components**: shadcn/ui component library built on Radix UI primitives
- **Styling**: Tailwind CSS with CSS variables for theming (dark trading theme)
- **Charts**: TradingView lightweight-charts loaded via CDN for candlestick visualization
- **Typography**: Inter (sans-serif) for UI text, JetBrains Mono (monospace) for numbers/code

**Shared UI Components** (in `client/src/components/ui/`):
- `PageContainer`: Standardized page wrapper with consistent max-width (7xl), responsive padding, and spacing
- `PageHeader`: Unified header with icon, title, subtitle, optional badge, and action slot
- `StatCard`: Reusable metric card with label, value, optional subtitle, icon, and trend indicator

The frontend consists of the following pages:
1. **Watchlist**: Displays top movers with signal indicators, click-to-view chart modals
2. **InTeL (Paper Account)**: Main paper trading with 5x leverage, $10K capital
3. **Paper Ready**: 20x leverage, $1K capital paper trading
4. **Paper Bi**: 15x bidirectional (long/short) paper trading
5. **Short Lab**: Short-only paper trading for testing short strategies
6. **Daily P&L Dashboard**: Real-time daily performance monitoring across all accounts
7. **Strategy Optimizer**: Walk-forward parameter optimization for LONG and SHORT strategies
8. **Auto Deploy Dashboard**: Automated strategy deployment for InTeL paper trading

### Backend Architecture
- **Runtime**: Node.js with Express 5
- **Language**: TypeScript compiled with tsx
- **API Design**: RESTful endpoints under `/api/*` prefix
- **Data Flow**: All Binance API requests proxied through backend to enforce rate limiting and caching

Key backend modules:
- `binance.ts`: Handles all Binance API interactions with retry logic and caching
- `indicators.ts`: Calculates technical indicators (EMA, RSI) and signal logic
- `paper.ts`: Paper trading engine managing virtual positions, trades, and Exit Plan logic
- `cache.ts`: TTL-based caching with stale-while-revalidate pattern
- `queue.ts`: Rate limiting queue for API request throttling
- `config.ts`: Configuration for trading parameters and Exit Plan settings

### Signal Logic
The system calculates trading signals on 30-minute candles:
- **GRAY**: No signal / insufficient data
- **GREEN (Ready)**: Structure compression + EMA alignment (not overheated)
- **YELLOW (Confirm)**: Green conditions + volume confirmation
- **RED (Overheat)**: RSI > 75 or price too far from EMA20 - forces position close

### Regime Classification System
The system classifies each symbol into one of three market regimes (in `server/strategy.ts`):

**Regimes:**
- **PRE_PUMP**: Default state, early accumulation phase - entry allowed with PRE_PUMP_CONFIRM mode
- **CONTINUATION**: Mature uptrend with EMA20 trending up - triggers watch state, entry on retest
- **PARABOLIC**: Overextended move - entry blocked completely

**Regime Detection Logic:**
- PARABOLIC triggers when: RSI > 78, price > 10% above EMA20, 3-bar burst > 18%, or volume burst > 3x with > 10% move
- CONTINUATION triggers when: Price above EMA20, EMA20 trending up, tight range < 10%, RSI between 45-70, and 32+ bars above EMA20
- PRE_PUMP is the default when neither condition is met

**Entry Filters (in PRE_PUMP mode):**
- entryMaxRSI: 72 - blocks entry if RSI too high
- entryMaxDist20: 8% - blocks entry if price too far from EMA20
- wickBodyRatio: 1.5 - blocks entry on consecutive upper wick rejections with volume

### Continuation Watch State Machine
When a symbol enters CONTINUATION regime with a valid signal:
1. **Watch Started**: Records start candle time, peak high, expires after 12 bars
2. **Retest Detection**: Monitors for EMA20 retest (low touches EMA20 band, close holds above)
3. **Reclaim Detection**: After retest, monitors for EMA10/EMA20 reclaim with volume
4. **Entry Trigger**: Opens position with CONTINUATION_RETEST entry mode when reclaim confirmed
5. **Watch Expiry**: Cancels if 12 bars pass or regime becomes PARABOLIC

### Exit Plan Module
The paper trading engine uses a sophisticated Exit Plan for position management:
- **TP1 (50%)**: Sell when price touches peak zone (peakHigh * (1 - 0.6%))
- **TP2 (30%)**: Sell on EMA20 retest bounce + second peak zone touch
- **Runner (20%)**: Trail EMA10 - exit if close < EMA10 (confirmed) or close < EMA20
- **Stall Exit (50%)**: If price closes below EMA20 for 4+ consecutive bars with profit
- **Stop Loss**: Entry - (2 * avgAmplitude) or 2% minimum

Position tracking includes:
- `qtyRemaining`: Tracks partial exits
- `lastKlineUpdateMs`: Ensures fresh price data for exit decisions
- `lastActionCandleTime`: Prevents duplicate actions per candle
- Fallback processing when kline fetch fails (uses cached data + mark price)

### Data Refresh Strategy
- Top movers: Backend refreshes every 60 seconds, frontend polls every 8 seconds
- Kline data: Cached for 5 minutes, chart modal refreshes every 15 seconds
- Mark prices: Updated every 5 seconds for position P&L calculations
- Position klines: Dedicated interval every 10 seconds for all open positions
- Signal cooldown: 30 seconds minimum between state changes per symbol

### Database
- **ORM**: Drizzle ORM configured for PostgreSQL
- **Schema**: Defined in `shared/schema.ts` using Zod for validation
- **Migrations**: Managed via `drizzle-kit push`
- **Current State**: Schema primarily defines TypeScript types; paper trading state is in-memory
- **Equity Snapshots**: `equity_snapshots` table stores periodic snapshots (every 30s) for daily P&L calculations

### Daily P&L Dashboard
The Daily P&L Dashboard (`/daily`) provides real-time monitoring of all paper trading accounts:

**Key Metrics (10 MVP items):**
1. Today P&L (Realized + Unrealized + Fees)
2. Today Return % ((EndEquity - StartEquity) / StartEquity)
3. Intraday Equity Curve (30-second snapshots)
4. Drawdown (Current & Max for the day)
5. Gross Notional (sum of absolute position values)
6. Net Exposure (long - short notional)
7. Leverage Used (grossNotional / equity)
8. Concentration (Top1 / Top3 position percentages)
9. Trade Quality (count, win rate, profit factor, avg win/loss, fees ratio)
10. Top Winners/Losers (by symbol)

**Time Zone:** Asia/Kuala_Lumpur (UTC+8)

**Risk Alerts:**
- Max Drawdown >= 5% (configurable) - Red alert
- Consecutive Losses >= 3 - Orange alert
- Fees Ratio >= 15% - Trading too frequently alert

**API Endpoints:**
- `GET /api/daily/days` - List recent 14 days
- `GET /api/daily/state?account=X&day=YYYY-MM-DD` - Daily statistics
- `POST /api/daily/toggle?account=X` - Pause/Resume auto trading

### Strategy Optimizer
The Strategy Optimizer (`/optimizer`) provides walk-forward parameter optimization for LONG and SHORT strategies with SSE streaming for real-time progress updates.

**Key Modules:**
- `server/optimizer/backtest-engine.ts`: Historical backtesting engine for LONG and SHORT strategies
- `server/optimizer/optimizer-runner.ts`: Job management and SSE streaming

**Configuration Options:**
- Strategy Side: LONG or SHORT
- Data Days: 7-180 days of historical data
- Top K Symbols: 5-50 symbols by volume
- Candidates: 10-200 parameter sets to test
- Walk-Forward Settings: Train days, test days, step days

**Account & Position Sizing (v2):**
- `initialEquityUSDT`: Starting capital (default 1000, configurable 100-100000)
- `leverage`: Trading leverage (default 3 LONG / 2 SHORT, configurable 1-20)
- `positionSizingMode`: Two modes available:
  - `RISK_PCT` (default): Size based on risk per trade
    - `riskPerTrade`: 0.5-2.5% of equity risked per trade
    - Position size: `qty = (equity * riskPerTrade) / (stopDistance * entryPrice)`
  - `FIXED_MARGIN`: Fixed margin per trade
    - `marginPerTradeUSDT`: 50-500 USDT margin per trade
    - Position size: `qty = (marginPerTrade * leverage) / entryPrice`
- `maxMarginUsePct`: Maximum margin utilization (default 90%)
- `maxOpenPositions`: 1-5 concurrent positions (default 1)

**Risk Constraints:**
- Margin tracking: Accumulates on entry, releases proportionally on partial/full exits
- Skip trades when: margin constraints violated or cash insufficient (logged)
- No liquidation simulation (v1)

**Trade-Level Recording:**
Each trade records: symbol, side, openedAt, closedAt, entryPrice, exitPrice, qty, notional, marginUsed, leverage, pnlRealized, fees, reasonEntry, reasonExit

**Scoring Formula:**
`score = returnPct - 1.5*maxDD + 0.2*log(trades) - 0.8*feesRatio`

Note: returnPct calculated from equity curve (avoids capital size amplification effects)

**API Endpoints:**
- `POST /api/optimizer/start` - Start new optimization job (includes accountConfig)
- `GET /api/optimizer/status/:jobId` - Get job status and results
- `GET /api/optimizer/jobs` - List all optimization jobs
- `GET /api/optimizer/stream/:jobId` - SSE stream for real-time progress
- `POST /api/optimizer/adopt` - Adopt optimized parameters
- `GET /api/optimizer/adopted` - Get currently adopted parameters

### Auto Deploy Dashboard
The Auto Deploy Dashboard (`/autodeploy`) provides automated strategy deployment for InTeL paper trading based on optimizer results.

**Important:** This is SIMULATION ONLY - no real orders are placed.

**Key Features:**
- Auto-deploy is OFF by default (doesn't affect other pages)
- Automatically evaluates optimizer winners every 60 seconds when enabled
- Deploys strategies that meet threshold criteria to InTeL runtime
- Full version tracking and deployment history

**Eligibility Thresholds (all must pass):**
- `winRateMin`: >= 50% (configurable)
- `tradesMin`: >= 20 trades (configurable)
- `maxDDMax`: <= 30% max drawdown (configurable)
- `feesRatioMax`: <= 30% fees ratio (configurable)
- `scoreMin`: >= 0 score (configurable)

**Settings Storage:**
- `intelSettings.autoDeploy`: Main auto-deploy settings
  - `enabled`: boolean (default false)
  - `thresholds`: eligibility thresholds
  - `active`: currently deployed LONG/SHORT strategies
  - `history`: deployment history (last 20)
- `intelSettings.runtime`: Active strategy parameters for InTeL
  - `longParams`: LONG strategy parameters
  - `shortParams`: SHORT strategy parameters

**Version Control:**
- Each deployment generates a versionId (timestamp + hash)
- Older strategies cannot overwrite newer deployments
- Full history tracking for audit/rollback

**API Endpoints:**
- `GET /api/autodeploy/state` - Get current auto-deploy state
- `POST /api/autodeploy/toggle` - Enable/disable auto-deploy
- `POST /api/autodeploy/evaluate` - Manually trigger evaluation
- `POST /api/autodeploy/revert` - Clear active deployments
- `POST /api/autodeploy/thresholds` - Update eligibility thresholds
- `GET /api/autodeploy/runtime` - Get InTeL runtime parameters

### Build System
- Development: `tsx` for direct TypeScript execution with Vite dev server
- Production: Custom build script using esbuild for server, Vite for client
- Output: Server bundle at `dist/index.cjs`, client assets at `dist/public`

## External Dependencies

### Binance API Integration
- **Endpoints Used**:
  - `/fapi/v1/ticker/24hr` - 24h price statistics
  - `/fapi/v1/exchangeInfo` - Contract metadata
  - `/fapi/v1/klines` - Candlestick data
  - `/fapi/v1/premiumIndex` - Mark prices
- **Configuration**: Base URL configurable via `BINANCE_BASE_URL` env var
- **Rate Limiting**: Built-in queue limits requests to 5/second for klines

### Database
- PostgreSQL via `DATABASE_URL` environment variable
- Connection managed through Drizzle ORM with `pg` driver
- Session storage available via `connect-pg-simple`

### Frontend Libraries
- TradingView lightweight-charts (CDN) for candlestick rendering
- Radix UI primitives for accessible components
- Lucide React for icons

### Development Tools
- Replit-specific Vite plugins for error overlay and dev banner
- TypeScript with strict mode and path aliases