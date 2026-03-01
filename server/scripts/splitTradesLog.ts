import * as fs from "fs";
import * as path from "path";

const LOG_DIR = "./logs";
const ARCHIVE_DIR = path.join(LOG_DIR, "archive");
const BY_DAY_DIR = path.join(ARCHIVE_DIR, "trades_by_day");
const TRADES_FILE = path.join(LOG_DIR, "trades.jsonl");
const LEGACY_FILE = path.join(ARCHIVE_DIR, "trades_legacy.jsonl");
const CURRENT_FILE = path.join(LOG_DIR, "trades_current.jsonl");

const VALID_ACTIONS = new Set([
  "OPEN", "OPEN_S1_PEAK_REJECT", "OPEN_S2_BREAKDOWN_RETEST",
  "CLOSE_FULL", "CLOSE_PARTIAL",
  "CLOSE_TP1", "CLOSE_TP2", "CLOSE_STALL",
  "CLOSE_STOP", "CLOSE_TIME", "CLOSE_RUNNER", "CLOSE_OVERHEAT",
]);

function isLegacy(entry: any): boolean {
  const action = entry.actionType || "";
  if (action.endsWith("_BLOCKED")) return true;
  if (action.startsWith("HARNESS_")) return true;
  if (!entry.schemaVersion && !VALID_ACTIONS.has(action)) return true;
  return false;
}

function getDayKey(ts: number): string {
  const d = new Date(ts);
  return d.toISOString().slice(0, 10);
}

function run(): void {
  if (!fs.existsSync(TRADES_FILE)) {
    console.log("No trades.jsonl found.");
    return;
  }

  [ARCHIVE_DIR, BY_DAY_DIR].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });

  const content = fs.readFileSync(TRADES_FILE, "utf-8");
  const lines = content.trim().split("\n").filter(Boolean);

  const legacyLines: string[] = [];
  const currentLines: string[] = [];
  const byDay: Record<string, string[]> = {};

  let parseErrors = 0;

  for (const line of lines) {
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      parseErrors++;
      legacyLines.push(line);
      continue;
    }

    if (isLegacy(entry)) {
      legacyLines.push(line);
    } else {
      currentLines.push(line);
      const day = getDayKey(entry.ts || 0);
      if (!byDay[day]) byDay[day] = [];
      byDay[day].push(line);
    }
  }

  fs.writeFileSync(LEGACY_FILE, legacyLines.join("\n") + (legacyLines.length ? "\n" : ""));
  fs.writeFileSync(CURRENT_FILE, currentLines.join("\n") + (currentLines.length ? "\n" : ""));

  for (const [day, dayLines] of Object.entries(byDay)) {
    const dayFile = path.join(BY_DAY_DIR, `${day}.jsonl`);
    fs.writeFileSync(dayFile, dayLines.join("\n") + "\n");
  }

  console.log("\n========== SPLIT SUMMARY ==========");
  console.log(`Total lines:   ${lines.length}`);
  console.log(`Parse errors:  ${parseErrors}`);
  console.log(`Legacy lines:  ${legacyLines.length} -> ${LEGACY_FILE}`);
  console.log(`Current lines: ${currentLines.length} -> ${CURRENT_FILE}`);
  console.log(`\nCurrent lines by day:`);
  for (const [day, dayLines] of Object.entries(byDay).sort()) {
    console.log(`  ${day}: ${dayLines.length} entries`);
  }
  console.log("====================================\n");
}

run();
