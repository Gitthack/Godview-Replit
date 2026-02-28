const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const BASE_URL = `https://api.telegram.org/bot${BOT_TOKEN}`;

export async function sendTelegramMessage(text: string, chatId?: string): Promise<boolean> {
  const targetChat = chatId ?? process.env.TELEGRAM_CHAT_ID ?? "";

  if (!BOT_TOKEN || !targetChat) {
    console.error("[TG] Missing BOT_TOKEN or CHAT_ID — skipping send");
    return false;
  }

  const body = {
    chat_id: targetChat,
    text,
    parse_mode: "HTML" as const,
    disable_web_page_preview: true,
  };

  const res = await fetch(`${BASE_URL}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "unknown");
    throw new Error(`TG API ${res.status}: ${errText}`);
  }

  return true;
}
