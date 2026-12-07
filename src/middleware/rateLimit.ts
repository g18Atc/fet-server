import { NextFunction, Request, Response } from 'express';
import { isRedisReady, redis, withTimeout } from '../config/redis';

export interface RateLimitOptions {
  keyPrefix: string;
  windowMs: number;
  maxRequests: number;
}

interface MemoryBucket {
  count: number;
  resetAt: number;
}

function readPositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveClientKey(req: Request): string {
  const userId = req.user?.id;
  if (userId) return `user:${userId}`;
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return `ip:${forwarded.split(',')[0].trim()}`;
  }
  return `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, MemoryBucket>();

  return async function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> {
    const windowMs = Math.max(1000, options.windowMs);
    const maxRequests = Math.max(1, options.maxRequests);
    const key = `ratelimit:${options.keyPrefix}:${resolveClientKey(req)}`;

    let currentCount = 0;
    let resetAt = Date.now() + windowMs;
    let handledByRedis = false;

    if (isRedisReady()) {
      try {
        currentCount = await withTimeout(redis.incr(key), 750, 'Redis rate-limit INCR');
        if (currentCount === 1) {
          await withTimeout(redis.pexpire(key, windowMs), 750, 'Redis rate-limit PEXPIRE');
        } else {
          const ttl = await withTimeout(redis.pttl(key), 750, 'Redis rate-limit PTTL');
          if (ttl > 0) {
            resetAt = Date.now() + ttl;
          }
        }
        handledByRedis = true;
      } catch {
        handledByRedis = false;
      }
    }

    if (!handledByRedis) {
      const now = Date.now();
      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= now) {
        currentCount = 1;
        resetAt = now + windowMs;
        buckets.set(key, { count: 1, resetAt });
      } else {
        existing.count += 1;
        currentCount = existing.count;
        resetAt = existing.resetAt;
      }
    }

    const remaining = Math.max(0, maxRequests - currentCount);
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));

    res.setHeader('RateLimit-Limit', String(maxRequests));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(retryAfterSeconds));

    if (currentCount > maxRequests) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: 'Too many requests. Please try again later.',
        retryAfterSeconds,
      });
    }

    next();
  };
}

const DEFAULT_WINDOW_MS = readPositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);

export const generateRateLimiter = createRateLimiter({
  keyPrefix: 'generate',
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: readPositiveInt(process.env.RATE_LIMIT_GENERATE_MAX, 10),
});

export const importFetRateLimiter = createRateLimiter({
  keyPrefix: 'import-fet',
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: readPositiveInt(process.env.RATE_LIMIT_IMPORT_MAX, 20),
});

export const authRateLimiter = createRateLimiter({
  keyPrefix: 'auth',
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: readPositiveInt(process.env.RATE_LIMIT_AUTH_MAX, 30),
});
