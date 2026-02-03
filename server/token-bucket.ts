export interface TokenBucketStats {
  requestsTotal: number;
  retries429: number;
  retriesOther: number;
  avgWaitMs: number;
}

const stats: TokenBucketStats = {
  requestsTotal: 0,
  retries429: 0,
  retriesOther: 0,
  avgWaitMs: 0,
};

let totalWaitMs = 0;
let waitCount = 0;

export function getTokenBucketStats(): TokenBucketStats {
  return {
    ...stats,
    avgWaitMs: waitCount > 0 ? Math.round(totalWaitMs / waitCount) : 0,
  };
}

export function resetTokenBucketStats(): void {
  stats.requestsTotal = 0;
  stats.retries429 = 0;
  stats.retriesOther = 0;
  stats.avgWaitMs = 0;
  totalWaitMs = 0;
  waitCount = 0;
}

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private waitQueue: Array<() => void> = [];

  constructor(
    private maxTokens: number,
    private refillRate: number
  ) {
    this.tokens = maxTokens;
    this.lastRefill = Date.now();
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    const tokensToAdd = (elapsed / 1000) * this.refillRate;
    this.tokens = Math.min(this.maxTokens, this.tokens + tokensToAdd);
    this.lastRefill = now;
  }

  async acquire(): Promise<void> {
    this.refill();

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }

    const waitTime = ((1 - this.tokens) / this.refillRate) * 1000;
    totalWaitMs += waitTime;
    waitCount++;

    await new Promise<void>((resolve) => {
      setTimeout(() => {
        this.refill();
        this.tokens = Math.max(0, this.tokens - 1);
        resolve();
      }, waitTime);
    });
  }
}

const optimizerBucket = new TokenBucket(10, 20);

export async function fetchWithTokenBucket<T>(
  url: string,
  maxRetries: number = 3
): Promise<T> {
  stats.requestsTotal++;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    await optimizerBucket.acquire();

    try {
      const response = await fetch(url);

      if (response.status === 429) {
        stats.retries429++;
        const retryAfter = parseInt(response.headers.get("Retry-After") || "2", 10);
        const backoffMs = Math.min(retryAfter * 1000, 10000) * Math.pow(1.5, attempt);
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      return (await response.json()) as T;
    } catch (err: any) {
      if (attempt === maxRetries - 1) {
        throw err;
      }
      stats.retriesOther++;
      const backoffMs = 1000 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }

  throw new Error("Max retries exceeded");
}

export { optimizerBucket };
