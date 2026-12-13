import 'dotenv/config';
import { initDb, pool } from './config/db';
import { logError, logInfo } from './config/logger';
import { redis } from './config/redis';
import { app } from './server';
import { fetQueue } from './worker/queue';

const DEFAULT_PORT = Number(process.env.PORT) || 3000;

export async function startApiServer(port = DEFAULT_PORT) {
  if (!process.env.PROCESS_ROLE) {
    process.env.PROCESS_ROLE = 'api';
  }
  await initDb();
  const httpServer = app.listen(port, () => {
    logInfo('api_server_started', { port, role: process.env.PROCESS_ROLE });
  });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logInfo('api_server_shutdown_started', { signal });
    httpServer.close(async () => {
      await Promise.allSettled([fetQueue.close(), redis.quit(), pool.end()]);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  return { httpServer, shutdown };
}

if (require.main === module) {
  startApiServer().catch((err) => {
    logError('api_startup_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
