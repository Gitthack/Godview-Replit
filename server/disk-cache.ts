import fs from "fs";
import path from "path";
import zlib from "zlib";
import { promisify } from "util";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const CACHE_DIR = path.join(process.cwd(), "data", "klines_cache");
const DEFAULT_TTL_HOURS = 6;

interface CacheMetadata {
  createdAt: number;
  ttlMs: number;
  symbol: string;
  interval: string;
  days: number;
  barsCount: number;
}

export interface DiskCacheStats {
  hits: number;
  misses: number;
  writes: number;
  errors: number;
}

const stats: DiskCacheStats = {
  hits: 0,
  misses: 0,
  writes: 0,
  errors: 0,
};

export function getDiskCacheStats(): DiskCacheStats {
  return { ...stats };
}

export function resetDiskCacheStats(): void {
  stats.hits = 0;
  stats.misses = 0;
  stats.writes = 0;
  stats.errors = 0;
}

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function getCacheFilePath(symbol: string, interval: string, days: number): string {
  const safeName = `${symbol}_${interval}_${days}d.json.gz`;
  return path.join(CACHE_DIR, safeName);
}

function getMetaFilePath(symbol: string, interval: string, days: number): string {
  const safeName = `${symbol}_${interval}_${days}d.meta.json`;
  return path.join(CACHE_DIR, safeName);
}

export async function readKlinesFromDisk<T>(
  symbol: string,
  interval: string,
  days: number,
  ttlHours: number = DEFAULT_TTL_HOURS
): Promise<T[] | null> {
  try {
    const filePath = getCacheFilePath(symbol, interval, days);
    const metaPath = getMetaFilePath(symbol, interval, days);

    if (!fs.existsSync(filePath) || !fs.existsSync(metaPath)) {
      stats.misses++;
      return null;
    }

    const metaRaw = fs.readFileSync(metaPath, "utf-8");
    const meta: CacheMetadata = JSON.parse(metaRaw);

    const ttlMs = ttlHours * 60 * 60 * 1000;
    if (Date.now() - meta.createdAt > ttlMs) {
      stats.misses++;
      return null;
    }

    const compressed = fs.readFileSync(filePath);
    const decompressed = await gunzip(compressed);
    const data = JSON.parse(decompressed.toString("utf-8"));

    stats.hits++;
    return data as T[];
  } catch (err) {
    stats.errors++;
    return null;
  }
}

export async function writeKlinesToDisk<T>(
  symbol: string,
  interval: string,
  days: number,
  data: T[],
  ttlHours: number = DEFAULT_TTL_HOURS
): Promise<boolean> {
  try {
    ensureCacheDir();

    const filePath = getCacheFilePath(symbol, interval, days);
    const metaPath = getMetaFilePath(symbol, interval, days);

    const json = JSON.stringify(data);
    const compressed = await gzip(Buffer.from(json, "utf-8"));

    fs.writeFileSync(filePath, compressed);

    const meta: CacheMetadata = {
      createdAt: Date.now(),
      ttlMs: ttlHours * 60 * 60 * 1000,
      symbol,
      interval,
      days,
      barsCount: data.length,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta));

    stats.writes++;
    return true;
  } catch (err) {
    stats.errors++;
    return false;
  }
}

export function clearDiskCache(): number {
  try {
    if (!fs.existsSync(CACHE_DIR)) return 0;

    const files = fs.readdirSync(CACHE_DIR);
    for (const file of files) {
      fs.unlinkSync(path.join(CACHE_DIR, file));
    }
    return files.length;
  } catch {
    return 0;
  }
}

export function getDiskCacheSize(): { files: number; bytesTotal: number } {
  try {
    if (!fs.existsSync(CACHE_DIR)) return { files: 0, bytesTotal: 0 };

    const files = fs.readdirSync(CACHE_DIR);
    let bytesTotal = 0;
    let fileCount = 0;

    for (const file of files) {
      if (file.endsWith(".json.gz")) {
        const stat = fs.statSync(path.join(CACHE_DIR, file));
        bytesTotal += stat.size;
        fileCount++;
      }
    }

    return { files: fileCount, bytesTotal };
  } catch {
    return { files: 0, bytesTotal: 0 };
  }
}
