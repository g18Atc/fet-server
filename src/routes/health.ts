import { Router, Request, Response } from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import { pool } from '../config/db';
import { renderPrometheusMetrics } from '../config/metrics';
import { redis, withTimeout } from '../config/redis';
import { fetQueue, resolveFetEnginePaths } from '../worker/queue';

const execFileAsync = promisify(execFile);
export const healthRouter = Router();

interface CheckResult {
  status: 'up' | 'down';
  latencyMs: number;
  details?: string;
}

async function checkPostgres(): Promise<CheckResult> {
  const start = Date.now();
  try {
    await withTimeout(pool.query('SELECT 1'), 3000, 'Postgres check');
    return { status: 'up', latencyMs: Date.now() - start };
  } catch (err: any) {
    return { status: 'down', latencyMs: Date.now() - start, details: err.message };
  }
}

async function checkRedis(): Promise<CheckResult> {
  const start = Date.now();
  try {
    const pong = await withTimeout(redis.ping(), 3000, 'Redis check');
    if (pong !== 'PONG') throw new Error(`Unexpected PING response: ${pong}`);
    return { status: 'up', latencyMs: Date.now() - start };
  } catch (err: any) {
    return { status: 'down', latencyMs: Date.now() - start, details: err.message };
  }
}

async function checkFetEngine(): Promise<CheckResult> {
  const start = Date.now();
  const { binaryPath, libPath } = resolveFetEnginePaths();

  try {
    await fs.access(binaryPath, fsConstants.X_OK);

    const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], {
      timeout: 5000,
      env: {
        ...process.env,
        QT_QPA_PLATFORM: 'offscreen',
        LD_LIBRARY_PATH: `${libPath}:${process.env.LD_LIBRARY_PATH || ''}`,
      },
    });

    const versionLine = (stdout || stderr).trim().split('\n')[0] || 'executable verified';
    return { status: 'up', latencyMs: Date.now() - start, details: versionLine };
  } catch (err: any) {
    return {
      status: 'down',
      latencyMs: Date.now() - start,
      details: err.stderr?.trim() || err.message,
    };
  }
}

async function getQueueCounts() {
  try {
    return await withTimeout(
      fetQueue.getJobCounts('waiting', 'active', 'completed', 'failed'),
      2000,
      'Queue stats'
    );
  } catch {
    return null;
  }
}

// 1. Lightweight liveness probe (set this as Render's Health Check Path)
healthRouter.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    processRole: process.env.PROCESS_ROLE || 'all',
    uptimeSec: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// 2. Deep readiness probe (verifies DB, Redis, fet-cl binary, queue, and RAM)
healthRouter.get('/health/ready', async (_req: Request, res: Response) => {
  const [postgres, redisCheck, fetEngine, queue] = await Promise.all([
    checkPostgres(),
    checkRedis(),
    checkFetEngine(),
    getQueueCounts(),
  ]);

  const allUp =
    postgres.status === 'up' &&
    redisCheck.status === 'up' &&
    fetEngine.status === 'up';

  const mem = process.memoryUsage();

  res.status(allUp ? 200 : 503).json({
    status: allUp ? 'ready' : 'degraded',
    processRole: process.env.PROCESS_ROLE || 'all',
    uptimeSec: Math.round(process.uptime()),
    memoryMb: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
    },
    queue,
    checks: {
      postgres,
      redis: redisCheck,
      fetEngine,
    },
    timestamp: new Date().toISOString(),
  });
});

// 3. Prometheus operational metrics endpoint
healthRouter.get('/metrics', async (_req: Request, res: Response) => {
  const queue = await getQueueCounts();
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.status(200).send(renderPrometheusMetrics(queue));
});
