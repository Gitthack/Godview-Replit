import type { Express } from "express";
import { createServer, type Server } from "http";
import { getTopMovers, getKlines, getAllMarkPrices, startTopMoversRefresh, RawKline } from "./binance";
import { calculateSignal } from "./indicators";
import { paperEngine } from "./paper";
import { paperSettingsSchema } from "@shared/schema";
import type { TopMover, KlineData } from "@shared/schema";

let markPriceInterval: ReturnType<typeof setInterval> | null = null;
let signalProcessInterval: ReturnType<typeof setInterval> | null = null;

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  startTopMoversRefresh();

  markPriceInterval = setInterval(async () => {
    try {
      const symbols = paperEngine.getPositionSymbols();
      if (symbols.length === 0) return;
      
      const prices = await getAllMarkPrices();
      await paperEngine.updateMarkPrices(prices);
    } catch (err) {
      console.error("Error updating mark prices:", err);
    }
  }, 5000);

  app.get("/api/top-movers", async (req, res) => {
    try {
      const limit = parseInt(req.query.limit as string) || 50;
      const tickers = await getTopMovers(limit);
      
      // Fetch klines in parallel with concurrency limit
      const CONCURRENCY = 10;
      const results: TopMover[] = [];
      
      for (let i = 0; i < tickers.length; i += CONCURRENCY) {
        const batch = tickers.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (ticker) => {
            let signal;
            try {
              const klines = await getKlines(ticker.symbol);
              signal = calculateSignal(klines);
            } catch {
              signal = {
                color: "GRAY" as const,
                reasons: ["Failed to fetch kline data"],
                metrics: null,
              };
            }
            
            return {
              symbol: ticker.symbol,
              lastPrice: ticker.lastPrice,
              priceChangePercent: ticker.priceChangePercent,
              volume: ticker.volume,
              quoteVolume: ticker.quoteVolume,
              signal,
            };
          })
        );
        results.push(...batchResults);
      }
      
      res.json(results);
    } catch (err) {
      console.error("Error fetching top movers:", err);
      res.status(500).json({ error: "Failed to fetch top movers" });
    }
  });

  app.get("/api/klines", async (req, res) => {
    try {
      const symbol = req.query.symbol as string;
      if (!symbol) {
        return res.status(400).json({ error: "Symbol is required" });
      }
      
      const klines = await getKlines(symbol);
      const signal = calculateSignal(klines);
      
      const topMovers = await getTopMovers();
      const ticker = topMovers.find((t) => t.symbol === symbol);
      
      const response: KlineData = {
        symbol,
        klines: klines.map((k) => ({
          openTime: k.openTime,
          open: k.open,
          high: k.high,
          low: k.low,
          close: k.close,
          volume: k.volume,
          closeTime: k.closeTime,
        })),
        indicators: signal.metrics,
        signal,
        lastPrice: ticker?.lastPrice || klines[klines.length - 1]?.close.toString() || "0",
        priceChangePercent: ticker?.priceChangePercent || "0",
      };
      
      if (signal.color === "YELLOW" || signal.color === "GREEN") {
        const currentPrice = klines[klines.length - 1]?.close || 0;
        const avgAmplitude = signal.metrics?.avgAmpRecent || 0.02;
        const candleTime = klines[klines.length - 1]?.openTime || 0;
        
        await paperEngine.processSignal(
          symbol,
          signal.color,
          currentPrice,
          avgAmplitude,
          candleTime
        );
      }
      
      res.json(response);
    } catch (err) {
      console.error("Error fetching klines:", err);
      res.status(500).json({ error: "Failed to fetch klines" });
    }
  });

  app.get("/api/paper/state", (_req, res) => {
    try {
      const state = paperEngine.getState();
      res.json(state);
    } catch (err) {
      console.error("Error getting paper state:", err);
      res.status(500).json({ error: "Failed to get paper account state" });
    }
  });

  app.post("/api/paper/reset", (_req, res) => {
    try {
      paperEngine.reset();
      res.json({ success: true });
    } catch (err) {
      console.error("Error resetting paper account:", err);
      res.status(500).json({ error: "Failed to reset paper account" });
    }
  });

  app.post("/api/paper/toggle", (_req, res) => {
    try {
      const isPaused = paperEngine.togglePause();
      res.json({ isPaused });
    } catch (err) {
      console.error("Error toggling paper trading:", err);
      res.status(500).json({ error: "Failed to toggle paper trading" });
    }
  });

  app.post("/api/paper/settings", (req, res) => {
    try {
      const result = paperSettingsSchema.safeParse(req.body);
      if (!result.success) {
        return res.status(400).json({ error: "Invalid settings", details: result.error.flatten() });
      }
      
      paperEngine.updateSettings(result.data);
      res.json({ success: true });
    } catch (err) {
      console.error("Error updating paper settings:", err);
      res.status(500).json({ error: "Failed to update settings" });
    }
  });

  signalProcessInterval = setInterval(async () => {
    try {
      const topMovers = await getTopMovers(20);
      const prices = await getAllMarkPrices();
      
      for (const ticker of topMovers) {
        try {
          const klines = await getKlines(ticker.symbol);
          const signal = calculateSignal(klines);
          
          if (signal.color === "YELLOW" || signal.color === "GREEN" || signal.color === "RED") {
            const currentPrice = klines[klines.length - 1]?.close || 0;
            const avgAmplitude = signal.metrics?.avgAmpRecent || 0.02;
            const candleTime = klines[klines.length - 1]?.openTime || 0;
            
            await paperEngine.processSignal(
              ticker.symbol,
              signal.color,
              currentPrice,
              avgAmplitude,
              candleTime
            );
          }
        } catch (err) {
          console.error(`Error processing signal for ${ticker.symbol}:`, err);
        }
      }
      
      await paperEngine.updateMarkPrices(prices);
    } catch (err) {
      console.error("Error in signal processing interval:", err);
    }
  }, 15000);

  return httpServer;
}
