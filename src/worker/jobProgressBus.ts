import { EventEmitter } from 'events';
import IORedis from 'ioredis';
import { logWarn } from '../config/logger';
import { buildRedisOptions, isRedisReady, redis, withTimeout } from '../config/redis';
import type { SolverProgressEvent } from './solverProgress';

const JOB_EVENT_CHANNEL_PREFIX = 'fet:job:';
const JOB_PROGRESS_KEY_PREFIX = 'fet:job:progress:';
const PROGRESS_TTL_SECONDS = 86_400;

const localBus = new EventEmitter();
localBus.setMaxListeners(100);

let subscriberClient: IORedis | null = null;
const channelListenerCounts = new Map<string, number>();
const recentlyEmittedPayloads = new Map<string, number>();

function emitOnce(channel: string, serialized: string, event: SolverProgressEvent) {
  const now = Date.now();
  const dedupeKey = `${channel}:${serialized}`;
  const seenAt = recentlyEmittedPayloads.get(dedupeKey);
  if (seenAt !== undefined && now - seenAt < 5000) {
    return;
  }
  recentlyEmittedPayloads.set(dedupeKey, now);
  if (recentlyEmittedPayloads.size > 200) {
    const oldestKey = recentlyEmittedPayloads.keys().next().value;
    if (oldestKey !== undefined) {
      recentlyEmittedPayloads.delete(oldestKey);
    }
  }
  localBus.emit(channel, event);
}

export function getJobEventsChannel(jobId: string): string {
  return `${JOB_EVENT_CHANNEL_PREFIX}${jobId}:events`;
}

export function getJobProgressKey(jobId: string): string {
  return `${JOB_PROGRESS_KEY_PREFIX}${jobId}`;
}

function getOrCreateSubscriber(): IORedis | null {
  if (subscriberClient) return subscriberClient;
  if (!isRedisReady()) return null;

  subscriberClient = new IORedis({
    ...buildRedisOptions(),
    lazyConnect: false,
  });

  subscriberClient.on('error', (err) => {
    logWarn('redis_progress_subscriber_error', { error: err.message });
  });

  subscriberClient.on('message', (channel: string, message: string) => {
    try {
      const event = JSON.parse(message) as SolverProgressEvent;
      if (event && event.jobId) {
        emitOnce(channel, message, event);
      }
    } catch {
      // Ignore malformed pub/sub payloads
    }
  });

  return subscriberClient;
}

/**
 * Publishes a solver progress/status event to Redis Pub/Sub and caches the latest snapshot.
 * Always emits to the in-process bus so single-instance SSE clients stay responsive even if
 * Redis is temporarily degraded.
 */
export async function publishJobEvent(jobId: string, event: SolverProgressEvent): Promise<void> {
  const channel = getJobEventsChannel(jobId);
  const serialized = JSON.stringify(event);

  emitOnce(channel, serialized, event);

  if (!isRedisReady()) return;

  try {
    await withTimeout(
      Promise.all([
        redis.set(getJobProgressKey(jobId), serialized, 'EX', PROGRESS_TTL_SECONDS),
        redis.publish(channel, serialized),
      ]),
      1500,
      'Redis progress publish'
    );
  } catch (err: any) {
    logWarn('redis_progress_publish_skipped', { jobId, error: err.message });
  }
}

/**
 * Retrieves the most recent cached progress snapshot for a job, if present in Redis.
 */
export async function getLatestJobProgress(jobId: string): Promise<SolverProgressEvent | null> {
  if (!isRedisReady()) return null;

  try {
    const raw = await withTimeout(
      redis.get(getJobProgressKey(jobId)),
      1500,
      'Redis progress read'
    );
    return raw ? (JSON.parse(raw) as SolverProgressEvent) : null;
  } catch {
    return null;
  }
}

/**
 * Subscribes to live progress events for `jobId` via Redis Pub/Sub (with in-process fallback).
 * Returns a cleanup function that unsubscribes safely.
 */
export function subscribeJobEvents(
  jobId: string,
  listener: (event: SolverProgressEvent) => void
): () => void {
  const channel = getJobEventsChannel(jobId);
  localBus.on(channel, listener);

  const sub = getOrCreateSubscriber();
  const prevCount = channelListenerCounts.get(channel) ?? 0;
  channelListenerCounts.set(channel, prevCount + 1);

  if (sub && prevCount === 0) {
    sub.subscribe(channel).catch((err: Error) => {
      logWarn('redis_progress_subscribe_failed', { jobId, channel, error: err.message });
    });
  }

  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    localBus.off(channel, listener);

    const remaining = (channelListenerCounts.get(channel) ?? 1) - 1;
    if (remaining <= 0) {
      channelListenerCounts.delete(channel);
      if (subscriberClient) {
        subscriberClient.unsubscribe(channel).catch(() => {});
      }
    } else {
      channelListenerCounts.set(channel, remaining);
    }
  };
}
