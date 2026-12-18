// branch B: fixed-window rate limiter.
export class RateLimiter {
  private hits: number[] = [];

  constructor(private readonly max: number, private readonly windowMs: number) {}

  tryAcquire(now = Date.now()): boolean {
    this.hits = this.hits.filter((t) => now - t < this.windowMs);
    if (this.hits.length >= this.max) return false;
    this.hits.push(now);
    return true;
  }
}
