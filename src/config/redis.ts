import IORedis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

// maxRetriesPerRequest: null is required by BullMQ
export const redis = new IORedis(redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 10_000,
  retryStrategy: (times) => Math.min(times * 250, 5000),
  tls: redisUrl.startsWith('rediss://') ? {} : undefined,
});

redis.on('error', (err) => {
  console.error('Redis connection error:', err.message);
});

export function isRedisReady(): boolean {
  return redis.status === 'ready';
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}
