import type { Redis } from 'ioredis';
import type { RateLimiter } from '../core';

/** Fixed-window rate limiter on Redis (shared across API instances and workers). */
export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: Redis, private readonly prefix = 'nb:rl:') {}

  async hit(key: string, limit: number, windowSec: number): Promise<boolean> {
    const k = `${this.prefix}${key}:${Math.floor(Date.now() / 1000 / windowSec)}`;
    const results = await this.redis.multi().incr(k).expire(k, windowSec + 1).exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    return count <= limit;
  }
}
