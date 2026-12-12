import 'dotenv/config';
import { initDb, pool } from './config/db';
import { redis } from './config/redis';
import { app } from './server';
import { fetQueue } from './worker/fetWorker';

const PORT = Number(process.env.PORT) || 3000;

async function startApiServer() {
  await initDb();
  const httpServer = app.listen(PORT, () => {
    console.log(`FET API server (HTTP-only) listening on port ${PORT}`);
  });

  let closing = false;
  const handleSignal = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`API process received ${signal}, shutting down...`);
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
    console.error('API startup failed:', err);
    process.exit(1);
  });
}
