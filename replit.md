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

The frontend consists of two main pages:
1. **Watchlist**: Displays top movers with signal indicators, click-to-view chart modals
2. **Paper Account**: Shows simulated portfolio, positions, trades, and P&L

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