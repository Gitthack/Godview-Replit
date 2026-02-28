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

const sentKeys = new Map<string, number>();

const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

function cleanupSentKeys() {
  const now = Date.now();
  for (const [key, ts] of sentKeys) {
    if (now - ts > DEDUP_TTL_MS) sentKeys.delete(key);
  }
}

setInterval(cleanupSentKeys, 60 * 60 * 1000);

function dedupKey(p: OpenPositionPayload): string {
  if (p.tradeId) return p.tradeId;
  const tsRounded = p.timestamp.slice(0, 19);
  return `${p.strategy}|${p.version}|${p.side}|${p.symbol}|${p.entryPrice}|${tsRounded}`;
}

function isEnabled(): boolean {
  return process.env.TELEGRAM_ENABLED === "true" && process.env.TELEGRAM_NOTIFY_OPEN === "true";
}

function formatMessage(p: OpenPositionPayload): string {
  const prefix = process.env.TELEGRAM_PREFIX ?? "[SIM]";
  return [
    `<b>${prefix} 🟢 OPEN</b>`,
    `<b>strategy:</b> ${p.strategy}`,
    `<b>version:</b>  ${p.version}`,
    `<b>side:</b>     ${p.side}`,
    `<b>symbol:</b>   ${p.symbol}`,
    `<b>entry:</b>    ${p.entryPrice}`,
    `<b>size:</b>     ${p.size}`,
    `<b>signal:</b>   ${p.signal}`,
    `<b>time:</b>     ${p.timestamp}`,
    `<b>id:</b>       ${p.positionId} ${p.tradeId}`,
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
  if (!isEnabled()) return;

  const key = dedupKey(payload);
  if (sentKeys.has(key)) {
    console.info(`[NOTIFY] Dedup hit — skipping TG for ${payload.symbol} (key=${key})`);
    return;
  }

  sentKeys.set(key, Date.now());

  const text = formatMessage(payload);
  const ok = await sendWithRetry(text);

  if (ok) {
    console.info(`[NOTIFY] TG sent: OPEN ${payload.side} ${payload.symbol} @ ${payload.entryPrice}`);
  } else {
    console.error(`[NOTIFY] TG failed for ${payload.symbol} — logged, not retrying further`);
  }
}
