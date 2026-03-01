import * as fs from "fs";
import * as path from "path";

const LOG_DIR = "./logs";
const ARCHIVE_DIR = path.join(LOG_DIR, "archive");
const TRADES_FILE = path.join(LOG_DIR, "trades.jsonl");

const LEGACY_MARKERS = ["_BLOCKED", "HARNESS_"];
const SIZE_THRESHOLD = 500 * 1024;

function ensureDirs(): void {
  if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
}

function hasLegacyEntries(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const content = fs.readFileSync(filePath, "utf-8");
  return LEGACY_MARKERS.some(marker => content.includes(marker));
}

function makeArchiveName(): string {
  const now = new Date();
  const ts = now.toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
  return `trades_${ts}.jsonl`;
}

export function rotateIfNeeded(): boolean {
  if (!fs.existsSync(TRADES_FILE)) return false;

  const stats = fs.statSync(TRADES_FILE);
  const shouldRotate = stats.size > SIZE_THRESHOLD || hasLegacyEntries(TRADES_FILE);

  if (!shouldRotate) {
    console.log("[LOG_ROTATE] No rotation needed — file is clean and under threshold.");
    return false;
  }

  ensureDirs();

  const archiveName = makeArchiveName();
  const archivePath = path.join(ARCHIVE_DIR, archiveName);

  fs.renameSync(TRADES_FILE, archivePath);
  fs.writeFileSync(TRADES_FILE, "");

  console.log(`[LOG_ROTATE] Archived ${TRADES_FILE} -> ${archivePath}`);
  console.log(`[LOG_ROTATE] Fresh ${TRADES_FILE} created.`);
  return true;
}

if (process.argv[1]?.includes("logRotate")) {
  rotateIfNeeded();
}
