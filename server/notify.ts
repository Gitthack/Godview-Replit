import { sendTelegramMessage } from "./telegram";

export interface OpenPositionPayload {
  strategy: string;
  version: string;
  side: string;
  symbol: string;
  entryPrice: number;
  size: number;
  signal: string;
  timestamp: string;
  tradeId: string;
  positionId: string;
}

export interface ClosePositionPayload {
  strategy: string;
  version: string;
  side: string;
  symbol: string;
  entryPrice: number;
  exitPrice: number;
  size: number;
  pnl: number;
  reason: string;
  closeType: string;
  timestamp: string;
  tradeId: string;
  positionId: string;
}

const sentKeys = new Map<string, number>();

const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

function cleanupSentKeys() {
  const now = Date.now();
  for (const [key, ts] of sentKeys) {
    if (now - ts > DEDUP_TTL_MS) sentKeys.delete(key);
  }
}

setInterval(cleanupSentKeys, 60 * 60 * 1000);

function dedupKey(p: OpenPositionPayload | ClosePositionPayload): string {
  if (p.tradeId) return p.tradeId;
  const tsRounded = p.timestamp.slice(0, 19);
  return `${p.strategy}|${p.version}|${p.side}|${p.symbol}|${tsRounded}`;
}

function isOpenEnabled(): boolean {
  return process.env.TELEGRAM_ENABLED === "true" && process.env.TELEGRAM_NOTIFY_OPEN === "true";
}

function isCloseEnabled(): boolean {
  return process.env.TELEGRAM_ENABLED === "true" && process.env.TELEGRAM_NOTIFY_CLOSE === "true";
}

function formatOpenMessage(p: OpenPositionPayload): string {
  const prefix = process.env.TELEGRAM_PREFIX ?? "[SIM]";
  return [
    `<b>${prefix} 🟢 OPEN</b>`,
    `<b>strategy:</b> ${escapeHtml(p.strategy)}`,
    `<b>version:</b>  ${escapeHtml(p.version)}`,
    `<b>side:</b>     ${escapeHtml(p.side)}`,
    `<b>symbol:</b>   ${escapeHtml(p.symbol)}`,
    `<b>entry:</b>    ${p.entryPrice}`,
    `<b>size:</b>     ${p.size}`,
    `<b>signal:</b>   ${escapeHtml(p.signal)}`,
    `<b>time:</b>     ${escapeHtml(p.timestamp)}`,
    `<b>id:</b>       ${escapeHtml(p.positionId)} ${escapeHtml(p.tradeId)}`,
  ].join("\n");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatCloseMessage(p: ClosePositionPayload): string {
  const prefix = process.env.TELEGRAM_PREFIX ?? "[SIM]";
  const pnlEmoji = p.pnl >= 0 ? "🟢" : "🔴";
  const pnlSign = p.pnl >= 0 ? "+" : "";
  return [
    `<b>${prefix} ${pnlEmoji} CLOSE</b>`,
    `<b>type:</b>     ${escapeHtml(p.closeType)}`,
    `<b>strategy:</b> ${escapeHtml(p.strategy)}`,
    `<b>version:</b>  ${escapeHtml(p.version)}`,
    `<b>side:</b>     ${escapeHtml(p.side)}`,
    `<b>symbol:</b>   ${escapeHtml(p.symbol)}`,
    `<b>entry:</b>    ${p.entryPrice}`,
    `<b>exit:</b>     ${p.exitPrice}`,
    `<b>size:</b>     ${p.size}`,
    `<b>PnL:</b>      ${pnlSign}$${p.pnl.toFixed(2)}`,
    `<b>reason:</b>   ${escapeHtml(p.reason)}`,
    `<b>time:</b>     ${escapeHtml(p.timestamp)}`,
    `<b>id:</b>       ${escapeHtml(p.positionId)} ${escapeHtml(p.tradeId)}`,
  ].join("\n");
}

async function sendWithRetry(text: string, maxRetries = 3): Promise<boolean> {
  const delays = [500, 1000, 2000];
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await sendTelegramMessage(text);
      return true;
    } catch (err: any) {
      if (attempt < maxRetries) {
        const delay = delays[attempt] ?? 2000;
        console.warn(`[NOTIFY] TG send failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms: ${err.message}`);
        await new Promise(r => setTimeout(r, delay));
      } else {
        console.error(`[NOTIFY] TG send failed after ${maxRetries + 1} attempts: ${err.message}`);
        return false;
      }
    }
  }
  return false;
}

export async function notifyOpenPosition(payload: OpenPositionPayload): Promise<void> {
  if (!isOpenEnabled()) return;

  const key = `OPEN:${dedupKey(payload)}`;
  if (sentKeys.has(key)) {
    console.info(`[NOTIFY] Dedup hit — skipping TG for ${payload.symbol} (key=${key})`);
    return;
  }

  sentKeys.set(key, Date.now());

  const text = formatOpenMessage(payload);
  const ok = await sendWithRetry(text);

  if (ok) {
    console.info(`[NOTIFY] TG sent: OPEN ${payload.side} ${payload.symbol} @ ${payload.entryPrice}`);
  } else {
    console.error(`[NOTIFY] TG failed for ${payload.symbol} — logged, not retrying further`);
  }
}

export async function notifyClosePosition(payload: ClosePositionPayload): Promise<void> {
  if (!isCloseEnabled()) return;

  const key = `CLOSE:${dedupKey(payload)}`;
  if (sentKeys.has(key)) {
    console.info(`[NOTIFY] Dedup hit — skipping close TG for ${payload.symbol} (key=${key})`);
    return;
  }

  sentKeys.set(key, Date.now());

  const text = formatCloseMessage(payload);
  const ok = await sendWithRetry(text);

  if (ok) {
    console.info(`[NOTIFY] TG sent: CLOSE ${payload.closeType} ${payload.side} ${payload.symbol} PnL=$${payload.pnl.toFixed(2)}`);
  } else {
    console.error(`[NOTIFY] TG close failed for ${payload.symbol} — logged, not retrying further`);
  }
}
