type Task<T> = () => Promise<T>;

interface QueuedTask<T> {
  task: Task<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

export class RateLimitQueue {
  private queue: QueuedTask<unknown>[] = [];
  private processing = false;
  private lastProcessTime = 0;

  constructor(private maxPerSecond: number) {}

  async add<T>(task: Task<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve: resolve as (v: unknown) => void, reject });
      this.process();
    });
  }

  private async process(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    while (this.queue.length > 0) {
      const item = this.queue.shift();
      if (!item) break;

      const now = Date.now();
      const minInterval = 1000 / this.maxPerSecond;
      const elapsed = now - this.lastProcessTime;
      
      if (elapsed < minInterval) {
        await new Promise((r) => setTimeout(r, minInterval - elapsed));
      }

      this.lastProcessTime = Date.now();

      try {
        const result = await item.task();
        item.resolve(result);
      } catch (err) {
        item.reject(err as Error);
      }
    }

    this.processing = false;
  }
}
