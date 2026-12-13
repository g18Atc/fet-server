import 'dotenv/config';
import { initDb, pool } from './config/db';
import { logError, logInfo, logWarn } from './config/logger';
import { redis, withTimeout } from './config/redis';
import {
  fetQueue,
  reconcileOrphanedRunningJobs,
  resolveWorkerConcurrency,
  startFetWorker,
} from './worker/fetWorker';

export async function startWorkerProcess() {
  if (!process.env.PROCESS_ROLE) {
    process.env.PROCESS_ROLE = 'worker';
  }
  await initDb();
  try {
    await withTimeout(fetQueue.waitUntilReady(), 10_000, 'BullMQ worker readiness');
    const reconciled = await reconcileOrphanedRunningJobs();
    logInfo('worker_reconciled_orphaned_jobs', { reconciledCount: reconciled });
  } catch (err: any) {
    logWarn('worker_reconciliation_skipped', { error: err.message });
  }

  const concurrency = resolveWorkerConcurrency();
  const worker = startFetWorker({ concurrency });
  logInfo('worker_process_started', {
    concurrency,
    role: process.env.PROCESS_ROLE,
  });

  let draining = false;
  const shutdown = async (signal: string) => {
    if (draining) return;
    draining = true;
    logInfo('worker_shutdown_started', { signal });
    await Promise.allSettled([worker.close(), fetQueue.close(), redis.quit(), pool.end()]);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  return { worker, concurrency, shutdown };
}

if (require.main === module) {
  startWorkerProcess().catch((err) => {
    logError('worker_startup_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
