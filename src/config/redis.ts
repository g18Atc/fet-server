import IORedis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

// maxRetriesPerRequest: null is required by BullMQ
export const redis = new IORedis(redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 10_000,
  tls: redisUrl.startsWith('rediss://') ? {} : undefined,
});

redis.on('error', (err) => {
  console.error('Redis connection error:', err.message);
});
