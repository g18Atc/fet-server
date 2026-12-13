import IORedis, { RedisOptions } from 'ioredis';
import { logError } from './logger';

function stripQuotes(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function normalizeRedisUrl(raw: string): string {
  let cleaned = stripQuotes(raw);
  const cliMatch = cleaned.match(/(rediss?:\/\/\S+|https?:\/\/\S+)/i);
  if (cliMatch) {
    cleaned = cliMatch[1];
  }
  return cleaned || 'redis://localhost:6379';
}

export function buildRedisOptions(rawUrl?: string, fallbackToken?: string): RedisOptions {
  const inputUrl =
    rawUrl ??
    process.env.REDIS_URL ??
    process.env.UPSTASH_REDIS_REST_URL ??
    'redis://localhost:6379';

  const token = stripQuotes(
    fallbackToken ??
      process.env.REDIS_TOKEN ??
      process.env.UPSTASH_REDIS_REST_TOKEN ??
      ''
  );

  const normalizedUrl = normalizeRedisUrl(inputUrl);
  const parsed = new URL(normalizedUrl);
  const isHttpScheme = parsed.protocol === 'https:' || parsed.protocol === 'http:';
  const isUpstashHost = parsed.hostname.endsWith('.upstash.io');
  const useTls =
    parsed.protocol === 'rediss:' || parsed.protocol === 'https:' || isUpstashHost;

  const port = parsed.port ? Number(parsed.port) : 6379;
  const username = parsed.username
    ? decodeURIComponent(parsed.username)
    : isHttpScheme || isUpstashHost
      ? 'default'
      : undefined;
  const password = parsed.password
    ? decodeURIComponent(parsed.password)
    : token || undefined;

  let db: number | undefined;
  if (!isHttpScheme && parsed.pathname.length > 1) {
    const parsedDb = Number(parsed.pathname.slice(1));
    if (Number.isInteger(parsedDb) && parsedDb >= 0) {
      db = parsedDb;
    }
  }

  return {
    host: parsed.hostname || 'localhost',
    port,
    username,
    password,
    db,
    // maxRetriesPerRequest: null is required by BullMQ
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    family: 4,
    keepAlive: 30_000,
    connectTimeout: 10_000,
    retryStrategy: (times) => Math.min(times * 250, 5000),
    tls: useTls ? { servername: parsed.hostname } : undefined,
  };
}

export const redis = new IORedis(buildRedisOptions());

redis.on('error', (err) => {
  logError('redis_connection_error', { error: err.message });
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
