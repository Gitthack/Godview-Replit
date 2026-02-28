import type { Express } from "express";
import { createServer, type Server } from "http";
import { getTopMovers, getKlines, getAllMarkPrices, startTopMoversRefresh, getDataSourceHealth } from "./binance";
import { calculateSignal } from "./indicators";
import { classifyRegime } from "./strategy";
import { paperEngine } from "./paper";
import { paperV2Engine } from "./paper-v2";
import { shortLabEngine } from "./shortlab";
import { paperSettingsSchema } from "@shared/schema";
import { startSnapshotRecording, getRecentDays, getDailyState, toggleAutoTrading, getMonthlySummary, getAvailableMonths } from "./daily";
import type { TopMover, KlineData, Kline, RegimeInfo, SignalColor } from "@shared/schema";
import { 
  initializeAutoDeploy, 
  setAdoptedParamsRef, 
  getAutoDeployState, 
  toggleAutoDeploy, 
  evaluate as evaluateAutoDeploy, 
  revert as revertAutoDeploy, 
  updateThresholds,
  getIntelRuntime
} from "./autodeploy";
import {
  getAuditSymbols,
  auditPrices,
  getDiscrepancies,
  getEnvironmentInfo,
  getGuardHitCount,
  performComprehensiveAudit,
} from "./audit";
import * as auditRunner from "./audit-runner";
import { config } from "./config";
import {
  createProJob,
  startProOptimization,
  getProJob,
  subscribeToProJob,
  deployProStrategy,
} from "./optimizer/optimizer-pro-runner";
import { optimizerProJobRequestSchema } from "@shared/schema";

let markPriceInterval: ReturnType<typeof setInterval> | null = null;
let signalProcessInterval: ReturnType<typeof setInterval> | null = null;
let positionKlineInterval: ReturnType<typeof setInterval> | null = null;

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  await paperEngine.initialize();
  await paperV2Engine.initialize();

  await shortLabEngine.initialize();
  startTopMoversRefresh();

  markPriceInterval = setInterval(async () => {
    try {
      const symbols = paperEngine.getPositionSymbols();
      const symbolsV2 = paperV2Engine.getPositionSymbols();
      if (symbols.length === 0 && symbolsV2.length === 0) return;
      
      const prices = await getAllMarkPrices();
      await paperEngine.updateMarkPrices(prices);
      await paperV2Engine.updateMarkPrices(prices);
    } catch (err) {
      console.error("Error updating mark prices:", err);
    }
  }, 5000);

  app.get("/api/top-movers", async (req, res) => {
    try {
      const limit = parseInt(req.query.limit as string) || 50;
      const tickers = await getTopMovers(limit);
      
      const CONCURRENCY = 10;
      const results: TopMover[] = [];
      
      for (let i = 0; i < tickers.length; i += CONCURRENCY) {
        const batch = tickers.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (ticker) => {
            let signal;
            let klines: Kline[] = [];
            let regime: RegimeInfo | undefined;
            
            try {
              const rawKlines = await getKlines(ticker.symbol);
              klines = rawKlines.map(k => ({
                openTime: k.openTime,
                open: k.open,
                high: k.high,
                low: k.low,
                close: k.close,
                volume: k.volume,
                closeTime: k.closeTime,
              }));
              signal = calculateSignal(rawKlines);
              
              const regimeResult = classifyRegime(rawKlines);
              regime = {
                regime: regimeResult.regime,
                reasons: regimeResult.reasons,
              };
              
              if (signal.color === "GREEN" || signal.color === "YELLOW" || signal.color === "RED") {
                const currentPrice = klines[klines.length - 1]?.close || 0;
                const avgAmplitude = signal.metrics?.avgAmpRecent || 0.02;
                const candleTime = klines[klines.length - 1]?.openTime || 0;
                
                await paperEngine.processSignal(
                  ticker.symbol,
                  signal.color,
                  currentPrice,
                  avgAmplitude,
                  candleTime,
                  klines
                );
              }
            } catch {
              signal = {
                color: "GRAY" as const,
                reasons: ["Failed to fetch kline data"],
                metrics: null,
              };
              regime = undefined;
            }
            
            return {
              symbol: ticker.symbol,
              lastPrice: ticker.lastPrice,
              priceChangePercent: ticker.priceChangePercent,
              volume: ticker.volume,
              quoteVolume: ticker.quoteVolume,
              signal,
              regime,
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

  app.get("/api/commodities", async (req, res) => {
    try {
      const prices = await getAllMarkPrices();
      const tickers = await getTopMovers(200);
      const commodities: Array<{ symbol: string; name: string; price: number; change24h?: number; element: string }> = [];
      
      const goldPriceStr = prices.get("PAXGUSDT");
      if (goldPriceStr) {
        const goldTicker = tickers.find(t => t.symbol === "PAXGUSDT");
        commodities.push({
          symbol: "PAXGUSDT",
          name: "Gold (PAXG)",
          price: parseFloat(goldPriceStr),
          change24h: goldTicker ? parseFloat(goldTicker.priceChangePercent) : undefined,
          element: "Au",
        });
      }
      
      const silverPriceStr = prices.get("XAGUSDT");
      if (silverPriceStr) {
        const silverTicker = tickers.find(t => t.symbol === "XAGUSDT");
        commodities.push({
          symbol: "XAGUSDT",
          name: "Silver (XAG)",
          price: parseFloat(silverPriceStr),
          change24h: silverTicker ? parseFloat(silverTicker.priceChangePercent) : undefined,
          element: "Ag",
        });
      }
      
      res.json(commodities);
    } catch (err) {
      console.error("Error fetching commodities:", err);
      res.status(500).json({ error: "Failed to fetch commodities" });
    }
  });

  app.get("/api/klines", async (req, res) => {
    try {
      const symbol = req.query.symbol as string;
      if (!symbol) {
        return res.status(400).json({ error: "Symbol is required" });
      }
      
      const rawKlines = await getKlines(symbol);
      const signal = calculateSignal(rawKlines);
      const regimeResult = classifyRegime(rawKlines);
      
      const klines: Kline[] = rawKlines.map((k) => ({
        openTime: k.openTime,
        open: k.open,
        high: k.high,
        low: k.low,
        close: k.close,
        volume: k.volume,
        closeTime: k.closeTime,
      }));
      
      const topMovers = await getTopMovers();
      const ticker = topMovers.find((t) => t.symbol === symbol);
      
      const response: KlineData = {
        symbol,
        klines,
        indicators: signal.metrics,
        signal,
        regime: {
          regime: regimeResult.regime,
          reasons: regimeResult.reasons,
        },
        lastPrice: ticker?.lastPrice || klines[klines.length - 1]?.close.toString() || "0",
        priceChangePercent: ticker?.priceChangePercent || "0",
      };
      
      if (signal.color === "YELLOW" || signal.color === "GREEN" || signal.color === "RED") {
        const currentPrice = klines[klines.length - 1]?.close || 0;
        const avgAmplitude = signal.metrics?.avgAmpRecent || 0.02;
        const candleTime = klines[klines.length - 1]?.openTime || 0;
        
        await paperEngine.processSignal(
          symbol,
          signal.color,
          currentPrice,
          avgAmplitude,
          candleTime,
          klines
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

  app.get("/api/paper/settings", (_req, res) => {
    try {
      const settings = paperEngine.getSettings();
      res.json(settings);
    } catch (err) {
      console.error("Error getting paper settings:", err);
      res.status(500).json({ error: "Failed to get paper settings" });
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

  app.post("/api/paper/manual/open", async (req, res) => {
    try {
      const { symbol, leverage, inputType, amountUSDT, slPct, tpPct } = req.body;
      
      if (!symbol || !leverage || !inputType || !amountUSDT) {
        return res.status(400).json({ error: "Missing required fields: symbol, leverage, inputType, amountUSDT" });
      }

      const prices = await getAllMarkPrices();
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) {
        return res.status(400).json({ error: `Cannot get mark price for ${symbol}` });
      }
      const markPrice = parseFloat(markPriceStr);

      const result = await paperEngine.manualOpen(
        symbol,
        leverage,
        inputType,
        amountUSDT,
        markPrice,
        slPct,
        tpPct
      );

      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }

      res.json({ success: true, position: result.position, trade: result.trade });
    } catch (err) {
      console.error("Error opening manual position:", err);
      res.status(500).json({ error: "Failed to open manual position" });
    }
  });

  app.post("/api/paper/manual/add", async (req, res) => {
    try {
      const { symbol, inputType, amountUSDT } = req.body;
      
      if (!symbol || !inputType || !amountUSDT) {
        return res.status(400).json({ error: "Missing required fields: symbol, inputType, amountUSDT" });
      }

      const prices = await getAllMarkPrices();
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) {
        return res.status(400).json({ error: `Cannot get mark price for ${symbol}` });
      }
      const markPrice = parseFloat(markPriceStr);

      const result = await paperEngine.manualAdd(symbol, inputType, amountUSDT, markPrice);

      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }

      res.json({ success: true, position: result.position, trade: result.trade });
    } catch (err) {
      console.error("Error adding to manual position:", err);
      res.status(500).json({ error: "Failed to add to manual position" });
    }
  });

  app.post("/api/paper/manual/close", async (req, res) => {
    try {
      const { symbol, closePct } = req.body;
      
      if (!symbol || closePct === undefined) {
        return res.status(400).json({ error: "Missing required fields: symbol, closePct" });
      }

      const prices = await getAllMarkPrices();
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) {
        return res.status(400).json({ error: `Cannot get mark price for ${symbol}` });
      }
      const markPrice = parseFloat(markPriceStr);

      const result = await paperEngine.manualClose(symbol, closePct, markPrice);

      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }

      res.json({ success: true, position: result.position, trade: result.trade });
    } catch (err) {
      console.error("Error closing manual position:", err);
      res.status(500).json({ error: "Failed to close manual position" });
    }
  });

  app.post("/api/paper/manual/close-all", async (req, res) => {
    try {
      const pricesStr = await getAllMarkPrices();
      const prices = new Map<string, number>();
      const entries = Array.from(pricesStr.entries());
      for (const [symbol, priceStr] of entries) {
        prices.set(symbol, parseFloat(priceStr));
      }
      const result = await paperEngine.manualCloseAll(prices);

      res.json({ success: true, closedCount: result.closedCount, totalPnl: result.totalPnl });
    } catch (err) {
      console.error("Error closing all positions:", err);
      res.status(500).json({ error: "Failed to close all positions" });
    }
  });

  app.get("/api/paper/weekly", async (req, res) => {
    try {
      const weekStartStr = req.query.weekStart as string;
      const weekEndStr = req.query.weekEnd as string;

      let weekStart: Date;
      let weekEnd: Date;

      if (weekStartStr && weekEndStr) {
        weekStart = new Date(weekStartStr);
        weekEnd = new Date(weekEndStr);
        weekEnd.setHours(23, 59, 59, 999);
      } else {
        const now = new Date();
        weekEnd = new Date(now);
        weekEnd.setDate(now.getDate() - now.getDay());
        weekEnd.setHours(23, 59, 59, 999);
        
        weekStart = new Date(weekEnd);
        weekStart.setDate(weekEnd.getDate() - 6);
        weekStart.setHours(0, 0, 0, 0);
      }

      const summary = paperEngine.getWeeklySummary(weekStart, weekEnd);
      res.json(summary);
    } catch (err) {
      console.error("Error getting weekly summary:", err);
      res.status(500).json({ error: "Failed to get weekly summary" });
    }
  });

  app.get("/api/paper/weeks", (_req, res) => {
    try {
      const weeks = paperEngine.getAvailableWeeks(12);
      res.json(weeks);
    } catch (err) {
      console.error("Error getting available weeks:", err);
      res.status(500).json({ error: "Failed to get available weeks" });
    }
  });

  // ==================== INTEL V2 API ====================
  app.get("/api/paper-v2/state", (_req, res) => {
    try {
      const state = paperV2Engine.getState();
      res.json(state);
    } catch (err) {
      console.error("Error getting paper-v2 state:", err);
      res.status(500).json({ error: "Failed to get paper-v2 account state" });
    }
  });

  app.get("/api/paper-v2/settings", (_req, res) => {
    try {
      const settings = paperV2Engine.getSettings();
      res.json(settings);
    } catch (err) {
      console.error("Error getting paper-v2 settings:", err);
      res.status(500).json({ error: "Failed to get paper-v2 settings" });
    }
  });

  app.post("/api/paper-v2/reset", (_req, res) => {
    try {
      paperV2Engine.reset();
      res.json({ success: true });
    } catch (err) {
      console.error("Error resetting paper-v2 account:", err);
      res.status(500).json({ error: "Failed to reset paper-v2 account" });
    }
  });

  app.post("/api/paper-v2/toggle", (_req, res) => {
    try {
      const isPaused = paperV2Engine.togglePause();
      res.json({ isPaused });
    } catch (err) {
      console.error("Error toggling paper-v2 trading:", err);
      res.status(500).json({ error: "Failed to toggle paper-v2 trading" });
    }
  });

  app.post("/api/paper-v2/settings", (req, res) => {
    try {
      const result = paperSettingsSchema.safeParse(req.body);
      if (!result.success) {
        return res.status(400).json({ error: "Invalid settings", details: result.error.flatten() });
      }
      paperV2Engine.updateSettings(result.data);
      res.json({ success: true });
    } catch (err) {
      console.error("Error updating paper-v2 settings:", err);
      res.status(500).json({ error: "Failed to update settings" });
    }
  });

  app.post("/api/paper-v2/manual/open", async (req, res) => {
    try {
      const { symbol, leverage, inputType, amountUSDT, slPct, tpPct } = req.body;
      if (!symbol || !leverage || !inputType || !amountUSDT) {
        return res.status(400).json({ error: "Missing required fields: symbol, leverage, inputType, amountUSDT" });
      }
      const prices = await getAllMarkPrices();
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) {
        return res.status(400).json({ error: `Cannot get mark price for ${symbol}` });
      }
      const markPrice = parseFloat(markPriceStr);
      const result = await paperV2Engine.manualOpen(symbol, leverage, inputType, amountUSDT, markPrice, slPct, tpPct);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      res.json({ success: true, position: result.position, trade: result.trade });
    } catch (err) {
      console.error("Error opening manual position (v2):", err);
      res.status(500).json({ error: "Failed to open manual position" });
    }
  });

  app.post("/api/paper-v2/manual/add", async (req, res) => {
    try {
      const { symbol, inputType, amountUSDT } = req.body;
      if (!symbol || !inputType || !amountUSDT) {
        return res.status(400).json({ error: "Missing required fields: symbol, inputType, amountUSDT" });
      }
      const prices = await getAllMarkPrices();
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) {
        return res.status(400).json({ error: `Cannot get mark price for ${symbol}` });
      }
      const markPrice = parseFloat(markPriceStr);
      const result = await paperV2Engine.manualAdd(symbol, inputType, amountUSDT, markPrice);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      res.json({ success: true, position: result.position, trade: result.trade });
    } catch (err) {
      console.error("Error adding to manual position (v2):", err);
      res.status(500).json({ error: "Failed to add to manual position" });
    }
  });

  app.post("/api/paper-v2/manual/close", async (req, res) => {
    try {
      const { symbol, closePct } = req.body;
      if (!symbol || closePct === undefined) {
        return res.status(400).json({ error: "Missing required fields: symbol, closePct" });
      }
      const prices = await getAllMarkPrices();
      const markPriceStr = prices.get(symbol);
      if (!markPriceStr) {
        return res.status(400).json({ error: `Cannot get mark price for ${symbol}` });
      }
      const markPrice = parseFloat(markPriceStr);
      const result = await paperV2Engine.manualClose(symbol, closePct, markPrice);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      res.json({ success: true, position: result.position, trade: result.trade });
    } catch (err) {
      console.error("Error closing manual position (v2):", err);
      res.status(500).json({ error: "Failed to close manual position" });
    }
  });

  app.post("/api/paper-v2/manual/close-all", async (req, res) => {
    try {
      const pricesStr = await getAllMarkPrices();
      const prices = new Map<string, number>();
      const entries = Array.from(pricesStr.entries());
      for (const [symbol, priceStr] of entries) {
        prices.set(symbol, parseFloat(priceStr));
      }
      const result = await paperV2Engine.manualCloseAll(prices);
      res.json({ success: true, closedCount: result.closedCount, totalPnl: result.totalPnl });
    } catch (err) {
      console.error("Error closing all positions (v2):", err);
      res.status(500).json({ error: "Failed to close all positions" });
    }
  });

  app.get("/api/paper-v2/weekly", async (req, res) => {
    try {
      const weekStartStr = req.query.weekStart as string;
      const weekEndStr = req.query.weekEnd as string;
      let weekStart: Date;
      let weekEnd: Date;
      if (weekStartStr && weekEndStr) {
        weekStart = new Date(weekStartStr);
        weekEnd = new Date(weekEndStr);
        weekEnd.setHours(23, 59, 59, 999);
      } else {
        const now = new Date();
        weekEnd = new Date(now);
        weekEnd.setDate(now.getDate() - now.getDay());
        weekEnd.setHours(23, 59, 59, 999);
        weekStart = new Date(weekEnd);
        weekStart.setDate(weekEnd.getDate() - 6);
        weekStart.setHours(0, 0, 0, 0);
      }
      const summary = paperV2Engine.getWeeklySummary(weekStart, weekEnd);
      res.json(summary);
    } catch (err) {
      console.error("Error getting weekly summary (v2):", err);
      res.status(500).json({ error: "Failed to get weekly summary" });
    }
  });

  app.get("/api/paper-v2/weeks", (_req, res) => {
    try {
      const weeks = paperV2Engine.getAvailableWeeks(12);
      res.json(weeks);
    } catch (err) {
      console.error("Error getting available weeks (v2):", err);
      res.status(500).json({ error: "Failed to get available weeks" });
    }
  });

  // ==================== SHORT LAB API ====================
  app.get("/api/shortlab/state", async (req, res) => {
    try {
      const state = shortLabEngine.getState();
      res.json(state);
    } catch (err) {
      console.error("Error getting shortlab state:", err);
      res.status(500).json({ error: "Failed to get shortlab state" });
    }
  });

  app.post("/api/shortlab/reset", async (req, res) => {
    try {
      await shortLabEngine.reset();
      res.json({ success: true });
    } catch (err) {
      console.error("Error resetting shortlab:", err);
      res.status(500).json({ error: "Failed to reset shortlab" });
    }
  });

  app.post("/api/shortlab/toggleAuto", async (req, res) => {
    try {
      const autoEnabled = await shortLabEngine.toggleAuto();
      res.json({ success: true, autoEnabled });
    } catch (err) {
      console.error("Error toggling shortlab auto:", err);
      res.status(500).json({ error: "Failed to toggle auto" });
    }
  });

  app.get("/api/shortlab/settings", async (req, res) => {
    try {
      const settings = shortLabEngine.getSettings();
      res.json(settings);
    } catch (err) {
      console.error("Error getting shortlab settings:", err);
      res.status(500).json({ error: "Failed to get settings" });
    }
  });

  app.post("/api/shortlab/settings", async (req, res) => {
    try {
      await shortLabEngine.updateSettings(req.body);
      res.json({ success: true, settings: shortLabEngine.getSettings() });
    } catch (err) {
      console.error("Error updating shortlab settings:", err);
      res.status(500).json({ error: "Failed to update settings" });
    }
  });

  app.post("/api/shortlab/closeAll", async (req, res) => {
    try {
      const prices = await getAllMarkPrices();
      const numericPrices = new Map<string, number>();
      for (const [symbol, priceStr] of Array.from(prices.entries())) {
        numericPrices.set(symbol, parseFloat(priceStr));
      }
      await shortLabEngine.closeAll(numericPrices);
      res.json({ success: true });
    } catch (err) {
      console.error("Error closing all shortlab positions:", err);
      res.status(500).json({ error: "Failed to close all positions" });
    }
  });

  signalProcessInterval = setInterval(async () => {
    try {
      const topMovers = await getTopMovers(30);
      const prices = await getAllMarkPrices();
      
      for (const ticker of topMovers) {
        try {
          const rawKlines = await getKlines(ticker.symbol);
          const signal = calculateSignal(rawKlines);
          
          const klines: Kline[] = rawKlines.map(k => ({
            openTime: k.openTime,
            open: k.open,
            high: k.high,
            low: k.low,
            close: k.close,
            volume: k.volume,
            closeTime: k.closeTime,
          }));
          
          if (signal.color === "YELLOW" || signal.color === "GREEN" || signal.color === "RED") {
            const currentPrice = klines[klines.length - 1]?.close || 0;
            const avgAmplitude = signal.metrics?.avgAmpRecent || 0.02;
            const candleTime = klines[klines.length - 1]?.openTime || 0;
            
            await paperEngine.processSignal(
              ticker.symbol,
              signal.color,
              currentPrice,
              avgAmplitude,
              candleTime,
              klines
            );

            await paperV2Engine.processSignal(
              ticker.symbol,
              signal.color,
              currentPrice,
              avgAmplitude,
              candleTime,
              klines
            );
          }
          
          if (paperEngine.hasPosition(ticker.symbol)) {
            await paperEngine.updateKlinesAndProcess(ticker.symbol, klines, signal.color);
          }
          if (paperV2Engine.hasPosition(ticker.symbol)) {
            await paperV2Engine.updateKlinesAndProcess(ticker.symbol, klines, signal.color);
          }
        } catch (err) {
          console.error(`Error processing signal for ${ticker.symbol}:`, err);
        }
      }
      
      await paperEngine.updateMarkPrices(prices);
      await paperV2Engine.updateMarkPrices(prices);
      
      const numericPrices = new Map<string, number>();
      for (const [symbol, priceStr] of Array.from(prices.entries())) {
        numericPrices.set(symbol, parseFloat(priceStr));
      }

      for (const ticker of topMovers) {
        try {
          const rawKlines = await getKlines(ticker.symbol);
          const klines: Kline[] = rawKlines.map(k => ({
            openTime: k.openTime,
            open: k.open,
            high: k.high,
            low: k.low,
            close: k.close,
            volume: k.volume,
            closeTime: k.closeTime,
          }));
          const markPriceStr = prices.get(ticker.symbol);
          const markPrice = markPriceStr ? parseFloat(markPriceStr) : klines[klines.length - 1]?.close || 0;
          
          shortLabEngine.setKlines(ticker.symbol, klines);
          await shortLabEngine.processSignals(ticker.symbol, klines, markPrice);
        } catch {}
      }
      
      await shortLabEngine.updateMarkPrices(numericPrices);
      await shortLabEngine.checkExits(numericPrices);
    } catch (err) {
      console.error("Error in signal processing interval:", err);
    }
  }, 15000);

  positionKlineInterval = setInterval(async () => {
    try {
      const openPositionSymbols = paperEngine.getPositionSymbols();
      const openPositionSymbolsV2 = paperV2Engine.getPositionSymbols();
      const allSymbols = Array.from(new Set([...openPositionSymbols, ...openPositionSymbolsV2]));
      if (allSymbols.length === 0) return;

      const prices = await getAllMarkPrices();
      await paperEngine.updateMarkPrices(prices);
      await paperV2Engine.updateMarkPrices(prices);

      for (const symbol of allSymbols) {
        try {
          const rawKlines = await getKlines(symbol);
          
          const signal = calculateSignal(rawKlines);
          const klines: Kline[] = rawKlines.map(k => ({
            openTime: k.openTime,
            open: k.open,
            high: k.high,
            low: k.low,
            close: k.close,
            volume: k.volume,
            closeTime: k.closeTime,
          }));

          if (paperEngine.hasPosition(symbol)) {
            await paperEngine.updateKlinesAndProcess(symbol, klines, signal.color);
          }
          if (paperV2Engine.hasPosition(symbol)) {
            await paperV2Engine.updateKlinesAndProcess(symbol, klines, signal.color);
          }
        } catch (err) {
          console.error(`[PAPER] Error fetching klines for ${symbol}, attempting fallback:`, err);
          try {
            if (paperEngine.hasPosition(symbol)) {
              await paperEngine.processExitWithCachedData(symbol);
            }
            if (paperV2Engine.hasPosition(symbol)) {
              await paperV2Engine.processExitWithCachedData(symbol);
            }
          } catch (fallbackErr) {
            console.error(`[PAPER] Fallback also failed for ${symbol}:`, fallbackErr);
          }
        }
      }
    } catch (err) {
      console.error("Error in position kline interval:", err);
    }
  }, 10000);

  // Start equity snapshot recording for daily dashboard
  startSnapshotRecording();

  // Daily P&L Dashboard API endpoints
  app.get("/api/daily/days", async (req, res) => {
    try {
      const days = await getRecentDays(14);
      res.json(days);
    } catch (error) {
      console.error("Error getting daily days:", error);
      res.status(500).json({ error: "Failed to get days" });
    }
  });

  app.get("/api/daily/state", async (req, res) => {
    try {
      const account = (req.query.account as string) || "paper";
      const day = req.query.day as string | undefined;
      const state = await getDailyState(account, day);
      res.json(state);
    } catch (error) {
      console.error("Error getting daily state:", error);
      res.status(500).json({ error: "Failed to get daily state" });
    }
  });

  app.post("/api/daily/toggle", async (req, res) => {
    try {
      const account = (req.query.account as string) || "paper";
      const result = await toggleAutoTrading(account);
      res.json(result);
    } catch (error) {
      console.error("Error toggling auto trading:", error);
      res.status(500).json({ error: "Failed to toggle auto trading" });
    }
  });

  app.get("/api/daily/months", async (_req, res) => {
    try {
      res.json(getAvailableMonths());
    } catch (error) {
      res.status(500).json({ error: "Failed to get months" });
    }
  });

  app.get("/api/daily/monthly", async (req, res) => {
    try {
      const account = (req.query.account as string) || "paper";
      const month = req.query.month as string;
      if (!month || !/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ error: "Month required in YYYY-MM format" });
      }
      const summary = await getMonthlySummary(account, month);
      res.json(summary);
    } catch (error) {
      console.error("Error getting monthly summary:", error);
      res.status(500).json({ error: "Failed to get monthly summary" });
    }
  });

  // Strategy Optimizer API endpoints
  const { 
    generateJobId, 
    getJob, 
    getAllJobs, 
    startOptimizationJob, 
    registerSSEClient 
  } = await import("./optimizer/optimizer-runner");
  const { optimizerJobRequestSchema } = await import("@shared/schema");

  app.post("/api/optimizer/start", async (req, res) => {
    try {
      const parseResult = optimizerJobRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({ error: parseResult.error.message });
      }
      
      const jobId = generateJobId();
      await startOptimizationJob(jobId, parseResult.data);
      
      res.json({ jobId, status: "started" });
    } catch (error: any) {
      console.error("Error starting optimizer job:", error);
      res.status(500).json({ error: error.message || "Failed to start optimizer" });
    }
  });

  app.get("/api/optimizer/status/:jobId", async (req, res) => {
    try {
      const job = getJob(req.params.jobId);
      if (!job) {
        return res.status(404).json({ error: "Job not found" });
      }
      res.json(job);
    } catch (error: any) {
      console.error("Error getting optimizer status:", error);
      res.status(500).json({ error: error.message || "Failed to get status" });
    }
  });

  app.get("/api/optimizer/jobs", async (req, res) => {
    try {
      const jobs = getAllJobs();
      res.json(jobs);
    } catch (error: any) {
      console.error("Error listing optimizer jobs:", error);
      res.status(500).json({ error: error.message || "Failed to list jobs" });
    }
  });

  app.get("/api/optimizer/stream/:jobId", async (req, res) => {
    try {
      const jobId = req.params.jobId;
      const job = getJob(jobId);
      
      if (!job) {
        return res.status(404).json({ error: "Job not found" });
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders();

      registerSSEClient(jobId, res);

      res.write(`data: ${JSON.stringify({ 
        jobId, 
        progress: job.progress, 
        stage: job.stage, 
        log: "Connected to stream" 
      })}\n\n`);

    } catch (error: any) {
      console.error("Error setting up optimizer stream:", error);
      res.status(500).json({ error: error.message || "Failed to setup stream" });
    }
  });

  const adoptedParams: { LONG: any; SHORT: any } = { LONG: null, SHORT: null };
  
  initializeAutoDeploy();
  setAdoptedParamsRef(adoptedParams);

  app.post("/api/optimizer/adopt", async (req, res) => {
    try {
      const { side, params, metrics } = req.body;
      if (!side || !params || !metrics) {
        return res.status(400).json({ error: "Missing side, params, or metrics" });
      }
      
      adoptedParams[side as "LONG" | "SHORT"] = {
        params,
        metrics,
        adoptedAt: Date.now(),
      };
      
      console.log(`[OPTIMIZER] Adopted ${side} params:`, JSON.stringify(params));
      console.log(`[OPTIMIZER] ${side} metrics: Return ${metrics.returnPct?.toFixed(2)}%, Score ${metrics.score?.toFixed(2)}`);
      
      res.json({ success: true, side, adoptedAt: adoptedParams[side as "LONG" | "SHORT"].adoptedAt });
    } catch (error: any) {
      console.error("Error adopting optimizer params:", error);
      res.status(500).json({ error: error.message || "Failed to adopt params" });
    }
  });

  app.get("/api/optimizer/adopted", async (req, res) => {
    res.json(adoptedParams);
  });

  // ==================== OPTIMIZER PRO ROUTES ====================
  
  app.post("/api/optimizer_pro/start", async (req, res) => {
    try {
      const parsed = optimizerProJobRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.message });
      }
      
      const jobId = createProJob(parsed.data);
      setImmediate(() => startProOptimization(jobId));
      
      res.json({ jobId });
    } catch (error: any) {
      console.error("Error starting optimizer pro:", error);
      res.status(500).json({ error: error.message || "Failed to start optimization" });
    }
  });

  app.get("/api/optimizer_pro/status/:jobId", async (req, res) => {
    try {
      const { jobId } = req.params;
      const job = getProJob(jobId);
      
      if (!job) {
        return res.status(404).json({ error: "Job not found" });
      }
      
      res.json(job);
    } catch (error: any) {
      console.error("Error getting optimizer pro status:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/optimizer_pro/stream/:jobId", async (req, res) => {
    const { jobId } = req.params;
    const job = getProJob(jobId);
    
    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }
    
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    
    const sendSSE = (data: any) => {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    
    sendSSE({ type: "connected", jobId });
    
    const unsubscribe = subscribeToProJob(jobId, sendSSE);
    
    req.on("close", () => {
      unsubscribe();
    });
  });

  app.post("/api/optimizer_pro/deploy/:jobId", async (req, res) => {
    try {
      const { jobId } = req.params;
      const result = await deployProStrategy(jobId);
      
      if (!result.success) {
        return res.status(400).json({ error: result.message });
      }
      
      res.json({ success: true, message: result.message });
    } catch (error: any) {
      console.error("Error deploying pro strategy:", error);
      res.status(500).json({ error: error.message || "Failed to deploy" });
    }
  });

  app.get("/api/optimizer_pro/deployed", async (req, res) => {
    try {
      const fs = await import("fs").then(m => m.promises);
      const path = "/data/deployed_strategy.json";
      
      try {
        const data = await fs.readFile(path, "utf-8");
        res.json(JSON.parse(data));
      } catch {
        res.json(null);
      }
    } catch (error: any) {
      console.error("Error getting deployed strategy:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/autodeploy/state", async (req, res) => {
    try {
      const state = getAutoDeployState();
      res.json(state);
    } catch (error: any) {
      console.error("Error getting autodeploy state:", error);
      res.status(500).json({ error: error.message || "Failed to get state" });
    }
  });

  app.post("/api/autodeploy/toggle", async (req, res) => {
    try {
      const { enabled } = req.body;
      if (typeof enabled !== "boolean") {
        return res.status(400).json({ error: "enabled must be a boolean" });
      }
      const state = toggleAutoDeploy(enabled);
      res.json(state);
    } catch (error: any) {
      console.error("Error toggling autodeploy:", error);
      res.status(500).json({ error: error.message || "Failed to toggle" });
    }
  });

  app.post("/api/autodeploy/evaluate", async (req, res) => {
    try {
      const state = evaluateAutoDeploy();
      res.json(state);
    } catch (error: any) {
      console.error("Error evaluating autodeploy:", error);
      res.status(500).json({ error: error.message || "Failed to evaluate" });
    }
  });

  app.post("/api/autodeploy/revert", async (req, res) => {
    try {
      const state = revertAutoDeploy();
      res.json(state);
    } catch (error: any) {
      console.error("Error reverting autodeploy:", error);
      res.status(500).json({ error: error.message || "Failed to revert" });
    }
  });

  app.post("/api/autodeploy/thresholds", async (req, res) => {
    try {
      const { winRateMin, tradesMin, maxDDMax, feesRatioMax, scoreMin } = req.body;
      const state = updateThresholds({ winRateMin, tradesMin, maxDDMax, feesRatioMax, scoreMin });
      res.json(state);
    } catch (error: any) {
      console.error("Error updating thresholds:", error);
      res.status(500).json({ error: error.message || "Failed to update thresholds" });
    }
  });

  app.get("/api/autodeploy/runtime", async (req, res) => {
    try {
      const runtime = getIntelRuntime();
      res.json(runtime);
    } catch (error: any) {
      console.error("Error getting runtime params:", error);
      res.status(500).json({ error: error.message || "Failed to get runtime" });
    }
  });

  // ========== AUDIT ROUTES ==========
  
  // Comprehensive audit endpoint
  app.get("/api/audit", async (req, res) => {
    try {
      const snapshot = auditRunner.getSnapshot();
      const job = auditRunner.getCurrentJob();
      
      res.json({
        meta: snapshot?.meta || {
          appVersion: "1.0.0",
          env: process.env.NODE_ENV || "development",
          binanceBaseUrl: config.binanceBaseUrl || "https://testnet.binancefuture.com",
          market: "USDT-M Futures (fapi)",
          interval: "30m",
          serverTimeMs: Date.now(),
        },
        lastUpdatedMs: snapshot?.lastUpdatedMs || null,
        status: job?.status === "running" ? "running" : (snapshot ? "ready" : "no_snapshot"),
        snapshot: snapshot || null,
        warningsSummary: snapshot?.warningsSummary || { total: 0, byType: {} },
        message: snapshot ? null : "No audit snapshot available. Call POST /api/audit/run to generate one.",
      });
    } catch (error: any) {
      console.error("Error getting audit snapshot:", error);
      res.status(500).json({ error: error.message || "Failed to get audit" });
    }
  });

  app.post("/api/audit/run", async (req, res) => {
    try {
      const top = Math.min(parseInt(req.query.top as string) || 10, 30);
      const klineLimit = Math.min(parseInt(req.query.klineLimit as string) || 200, 500);
      
      if (auditRunner.isJobRunning()) {
        const job = auditRunner.getCurrentJob();
        return res.json({ 
          jobId: job!.jobId, 
          startedAtMs: job!.startedAtMs,
          message: "Audit already running"
        });
      }
      
      const paperState = paperEngine.getState();
      const paperTrades = paperState.trades.map((t: any, idx: number) => ({
        id: idx + 1,
        symbol: t.symbol,
        side: t.side,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice || null,
        qty: t.qty,
        pnl: t.pnl,
        fee: t.fee,
      }));
      
      const jobId = await auditRunner.runAudit(paperTrades, top, klineLimit);
      res.json({ jobId, startedAtMs: Date.now() });
    } catch (error: any) {
      console.error("Error starting audit:", error);
      res.status(500).json({ error: error.message || "Failed to start audit" });
    }
  });

  app.get("/api/audit/progress", async (req, res) => {
    try {
      const jobId = req.query.jobId as string;
      if (!jobId) {
        return res.status(400).json({ error: "jobId required" });
      }
      
      const progress = auditRunner.getJobProgress(jobId);
      if (!progress) {
        return res.status(404).json({ error: "Job not found" });
      }
      
      res.json(progress);
    } catch (error: any) {
      console.error("Error getting audit progress:", error);
      res.status(500).json({ error: error.message || "Failed to get progress" });
    }
  });

  app.get("/api/audit/stream", async (req, res) => {
    const jobId = req.query.jobId as string;
    if (!jobId) {
      return res.status(400).json({ error: "jobId required" });
    }
    
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    
    const interval = setInterval(() => {
      const progress = auditRunner.getJobProgress(jobId);
      if (!progress) {
        res.write(`data: ${JSON.stringify({ error: "Job not found" })}\n\n`);
        clearInterval(interval);
        res.end();
        return;
      }
      
      res.write(`data: ${JSON.stringify(progress)}\n\n`);
      
      if (progress.status !== "running") {
        clearInterval(interval);
        res.end();
      }
    }, 500);
    
    req.on("close", () => {
      clearInterval(interval);
    });
  });
  
  app.get("/api/audit/env", async (req, res) => {
    try {
      const env = getEnvironmentInfo();
      res.json(env);
    } catch (error: any) {
      console.error("Error getting env info:", error);
      res.status(500).json({ error: error.message || "Failed to get env" });
    }
  });

  app.get("/api/audit/symbols", async (req, res) => {
    try {
      const symbols = await getAuditSymbols();
      res.json({ symbols });
    } catch (error: any) {
      console.error("Error getting audit symbols:", error);
      res.status(500).json({ error: error.message || "Failed to get symbols" });
    }
  });

  app.get("/api/audit/prices", async (req, res) => {
    try {
      const symbolsParam = req.query.symbols as string;
      let symbols: string[];
      
      if (symbolsParam) {
        symbols = symbolsParam.split(",").map(s => s.trim().toUpperCase());
      } else {
        symbols = await getAuditSymbols();
      }
      
      const audit = await auditPrices(symbols);
      res.json(audit);
    } catch (error: any) {
      console.error("Error auditing prices:", error);
      res.status(500).json({ error: error.message || "Failed to audit prices" });
    }
  });

  app.get("/api/audit/discrepancies", async (req, res) => {
    try {
      const discrepancies = await getDiscrepancies();
      res.json(discrepancies);
    } catch (error: any) {
      console.error("Error getting discrepancies:", error);
      res.status(500).json({ error: error.message || "Failed to get discrepancies" });
    }
  });

  app.get("/api/audit/guard-stats", async (req, res) => {
    try {
      res.json({
        guardHitCount: getGuardHitCount(),
        priceGuardEnabled: true,
      });
    } catch (error: any) {
      console.error("Error getting guard stats:", error);
      res.status(500).json({ error: error.message || "Failed to get stats" });
    }
  });

  // ========== DATA HEALTH / DIAGNOSTICS ROUTES ==========
  
  app.get("/api/health/binance", async (req, res) => {
    try {
      const health = getDataSourceHealth();
      const serverTime = Date.now();
      
      // Try to fetch server time from Binance
      let binanceServerTime = 0;
      let timeDriftMs = 0;
      
      try {
        const timeRes = await fetch(`${health.baseUrl}/fapi/v1/time`);
        if (timeRes.ok) {
          const data = await timeRes.json();
          binanceServerTime = data.serverTime;
          timeDriftMs = serverTime - binanceServerTime;
        }
      } catch (e) {
        // Ignore - just means API is geo-blocked
      }
      
      // Get sample price comparison if API is accessible
      const priceChecks: Array<{
        symbol: string;
        lastPrice: number | null;
        markPrice: number | null;
        klineClose: number | null;
        diffLastVsMark: number | null;
        diffLastVsKline: number | null;
        status: "OK" | "WARN" | "ERROR";
      }> = [];
      
      if (!health.useFallbackData) {
        try {
          const tickers = await getTopMovers(5);
          const markPrices = await getAllMarkPrices();
          
          for (const ticker of tickers) {
            const symbol = ticker.symbol;
            const lastPrice = parseFloat(ticker.lastPrice);
            const markPriceStr = markPrices.get(symbol);
            const markPrice = markPriceStr ? parseFloat(markPriceStr) : null;
            
            let klineClose: number | null = null;
            try {
              const klines = await getKlines(symbol, "1m", 1);
              if (klines.length > 0) {
                klineClose = klines[klines.length - 1].close;
              }
            } catch (e) {
              // Ignore
            }
            
            const diffLastVsMark = markPrice ? ((lastPrice - markPrice) / markPrice) * 100 : null;
            const diffLastVsKline = klineClose ? ((lastPrice - klineClose) / klineClose) * 100 : null;
            
            let status: "OK" | "WARN" | "ERROR" = "OK";
            if (diffLastVsMark !== null && Math.abs(diffLastVsMark) > 0.5) status = "WARN";
            if (diffLastVsKline !== null && Math.abs(diffLastVsKline) > 0.5) status = "WARN";
            
            priceChecks.push({
              symbol,
              lastPrice,
              markPrice,
              klineClose,
              diffLastVsMark,
              diffLastVsKline,
              status,
            });
          }
        } catch (e) {
          // Ignore - fallback mode
        }
      }
      
      res.json({
        baseUrl: health.baseUrl,
        useFallbackData: health.useFallbackData,
        lastKnownPricesCount: health.lastKnownPricesCount,
        serverTimeLocal: serverTime,
        binanceServerTime,
        timeDriftMs,
        dataSource: health.useFallbackData ? "FALLBACK" : "LIVE",
        priceChecks,
        status: health.useFallbackData ? "FALLBACK_MODE" : "OK",
      });
    } catch (error: any) {
      console.error("Error getting health:", error);
      res.status(500).json({ error: error.message || "Failed to get health" });
    }
  });

  app.post("/debug/notify-open", async (req, res) => {
    if (process.env.TELEGRAM_ENABLED !== "true") {
      return res.status(400).json({ error: "TELEGRAM_ENABLED is not true" });
    }
    const { notifyOpenPosition } = await import("./notify");
    const payload = {
      strategy: req.body.strategy ?? "intel",
      version: req.body.version ?? "v2",
      side: req.body.side ?? "LONG",
      symbol: req.body.symbol ?? "BTCUSDT",
      entryPrice: req.body.entryPrice ?? 67000,
      size: req.body.size ?? 0.01,
      signal: req.body.signal ?? "DEBUG_TEST",
      timestamp: new Date().toISOString(),
      tradeId: req.body.tradeId ?? `debug-${Date.now()}`,
      positionId: req.body.positionId ?? `pos-debug-${Date.now()}`,
    };
    await notifyOpenPosition(payload);
    res.json({ ok: true, payload });
  });

  return httpServer;
}
