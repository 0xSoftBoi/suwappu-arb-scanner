/**
 * Paces quote requests under the API's per-agent, per-minute request limit.
 *
 * The API counts requests in a sliding 60-second window. It reports the plan's
 * limit in X-RateLimit-Limit and refuses the excess with 429 + Retry-After.
 */

// The extra half second absorbs jitter between send time and server arrival.
const WINDOW_MS = 60_500;
export const FREE_TIER_QUOTES_PER_MINUTE = 30;
/** A longer Retry-After is reported as a failure instead of holding the scan. */
export const MAX_RETRY_AFTER_MS = 120_000;

/** Retry-After is either delta-seconds or an HTTP date. */
export function retryAfterMs(value: string | null, now: number): number {
  if (value !== null && value.trim() !== "") {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(1, seconds) * 1_000;
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.max(1_000, date - now);
  }
  return 60_000;
}

export class QuoteRateLimiter {
  // Times come from the monotonic clock: a wall-clock step must not stall a scan.
  private sentAt: number[] = [];
  private planLimit: number | undefined;
  private pausedUntil = 0;
  private reportedUntil = 0;

  /**
   * @param cap operator ceiling; without one the plan limit the API announces
   *            applies, and the free tier is assumed until the first response.
   */
  constructor(
    private readonly cap?: number,
    private readonly onWait: (waitMs: number) => void = () => {},
  ) {
    if (cap !== undefined && (!Number.isInteger(cap) || cap < 1)) {
      throw new Error("Quotes per minute must be a positive integer");
    }
  }

  private limit(): number {
    const plan = this.planLimit ?? this.cap ?? FREE_TIER_QUOTES_PER_MINUTE;
    return Math.min(plan, this.cap ?? plan);
  }

  /**
   * Resolve once `count` more requests fit in the window, without taking them.
   * Starting a scan with room for all of it keeps its 60-second quotes alive.
   */
  waitForRoom(count: number): Promise<void> {
    return this.wait(count, false);
  }

  /** Resolve once one more request fits, and take that slot. */
  acquire(): Promise<void> {
    return this.wait(1, true);
  }

  private async wait(count: number, take: boolean): Promise<void> {
    while (true) {
      const now = performance.now();
      if (this.pausedUntil - now > MAX_RETRY_AFTER_MS) {
        throw new Error(
          `Suwappu quote not sent: rate limited for ${Math.ceil((this.pausedUntil - now) / 1_000)}s`,
        );
      }
      this.sentAt = this.sentAt.filter((sentAt) => sentAt > now - WINDOW_MS);
      const limit = this.limit();
      const mustExpire = this.sentAt.length + Math.min(count, limit) - limit;
      const slotFreeAt = mustExpire > 0 ? this.sentAt[mustExpire - 1] + WINDOW_MS : now;
      const readyAt = Math.max(slotFreeAt, this.pausedUntil);
      if (readyAt <= now) {
        // Checked and taken in one synchronous step, so concurrent callers
        // cannot claim the same slot.
        if (take) this.sentAt.push(now);
        return;
      }
      if (now >= this.reportedUntil) {
        this.reportedUntil = readyAt;
        this.onWait(readyAt - now);
      }
      await new Promise((resolve) => setTimeout(resolve, readyAt - now));
    }
  }

  observe(headers: Headers): void {
    const limit = Number(headers.get("X-RateLimit-Limit"));
    if (Number.isInteger(limit) && limit > 0) this.planLimit = limit;
  }

  pauseFor(durationMs: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, performance.now() + durationMs);
  }
}
