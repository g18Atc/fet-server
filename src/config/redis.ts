import IORedis from 'ioredis';

// maxRetriesPerRequest: null is required by BullMQ
export const redis = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
  tls: process.env.REDIS_URL?.startsWith('rediss://') ? {} : undefined,
});
