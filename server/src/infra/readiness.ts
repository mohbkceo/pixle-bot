import type { Redis } from 'ioredis';
import { mongoReady } from '../database';

export async function checkReadiness(redis: Pick<Redis, 'status' | 'ping'>) {
  const [mongo, redisReady] = await Promise.all([
    mongoReady(),
    redis.status === 'ready' ? redis.ping().then((reply) => reply === 'PONG', () => false) : false,
  ]);
  return { ok: mongo && redisReady, mongo, redis: redisReady };
}
