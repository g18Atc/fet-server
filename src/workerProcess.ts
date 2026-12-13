import 'dotenv/config';
import { initDb, pool } from './config/db';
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
    console.log(`Worker reconciled ${reconciled} orphaned RUNNING job(s).`);
  } catch (err: any) {
    console.warn(`Worker skipped startup job reconciliation: ${err.message}`);
  }

  const concurrency = resolveWorkerConcurrency();
  const worker = startFetWorker({ concurrency });
  console.log(`FET BullMQ Worker process running (concurrency=${concurrency})`);

  let draining = false;
  const stopWorker = async (signal: string) => {
    if (draining) return;
    draining = true;
    console.log(`Worker process received ${signal}, draining jobs...`);
    await Promise.allSettled([worker.close(), fetQueue.close(), redis.quit(), pool.end()]);
    process.exit(0);
  };

  process.on('SIGINT', () => void stopWorker('SIGINT'));
  process.on('SIGTERM', () => void stopWorker('SIGTERM'));
}

if (require.main === module) {
  startWorkerProcess().catch((err) => {
    console.error('Worker process startup failed:', err);
    process.exit(1);
  });
}
