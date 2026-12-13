import 'dotenv/config';
import { initDb, pool } from './config/db';
import { logError, logInfo } from './config/logger';
import { redis } from './config/redis';
import { app } from './server';
import { fetQueue } from './worker/fetWorker';

const PORT = Number(process.env.PORT) || 3000;

async function startApiServer() {
  await initDb();
  const httpServer = app.listen(PORT, () => {
    logInfo('api_server_started', { port: PORT, role: process.env.PROCESS_ROLE || 'api' });
  });

  let closing = false;
  const handleSignal = async (signal: string) => {
    if (closing) return;
    closing = true;
    logInfo('api_server_shutdown_started', { signal });
    httpServer.close(async () => {
      await Promise.allSettled([fetQueue.close(), redis.quit(), pool.end()]);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void handleSignal('SIGINT'));
  process.on('SIGTERM', () => void handleSignal('SIGTERM'));
}

if (require.main === module) {
  startApiServer().catch((err) => {
    logError('api_startup_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
