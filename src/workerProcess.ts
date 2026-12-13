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

async function startWorkerProcess() {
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
    role: process.env.PROCESS_ROLE || 'worker',
  });

  let draining = false;
  const stopWorker = async (signal: string) => {
    if (draining) return;
    draining = true;
    logInfo('worker_shutdown_started', { signal });
    await Promise.allSettled([worker.close(), fetQueue.close(), redis.quit(), pool.end()]);
    process.exit(0);
  };

  process.on('SIGINT', () => void stopWorker('SIGINT'));
  process.on('SIGTERM', () => void stopWorker('SIGTERM'));
}

if (require.main === module) {
  startWorkerProcess().catch((err) => {
    logError('worker_startup_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
