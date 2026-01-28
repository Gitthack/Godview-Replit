interface CacheEntry<T> {
  data: T;
  expiry: number;
  stale?: boolean;
}

export class TTLCache<T> {
  private cache: Map<string, CacheEntry<T>> = new Map();
  private pendingRequests: Map<string, Promise<T>> = new Map();

  constructor(private defaultTTL: number) {}

  get(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiry) {
      return null;
    }
    return entry.data;
  }

  getStale(key: string): { data: T; stale: boolean } | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    const stale = Date.now() > entry.expiry;
    return { data: entry.data, stale };
  }

  set(key: string, data: T, ttl?: number): void {
    this.cache.set(key, {
      data,
      expiry: Date.now() + (ttl || this.defaultTTL),
    });
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(): void {
    this.cache.clear();
  }

  async getOrFetch(key: string, fetcher: () => Promise<T>, ttl?: number): Promise<T> {
    const cached = this.get(key);
    if (cached !== null) return cached;

    const pending = this.pendingRequests.get(key);
    if (pending) return pending;

    const promise = fetcher();
    this.pendingRequests.set(key, promise);

    try {
      const data = await promise;
      this.set(key, data, ttl);
      return data;
    } finally {
      this.pendingRequests.delete(key);
    }
  }

  async getOrFetchWithStale(key: string, fetcher: () => Promise<T>, ttl?: number): Promise<{ data: T; stale: boolean }> {
    const cached = this.get(key);
    if (cached !== null) return { data: cached, stale: false };

    const staleEntry = this.getStale(key);
    
    const pending = this.pendingRequests.get(key);
    if (pending) {
      if (staleEntry) return { data: staleEntry.data, stale: true };
      const data = await pending;
      return { data, stale: false };
    }

    const promise = fetcher();
    this.pendingRequests.set(key, promise);

    try {
      const data = await promise;
      this.set(key, data, ttl);
      return { data, stale: false };
    } catch (err) {
      if (staleEntry) return { data: staleEntry.data, stale: true };
      throw err;
    } finally {
      this.pendingRequests.delete(key);
    }
  }
}
