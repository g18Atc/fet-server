import { Router, Request, Response } from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import * as path from 'path';
import { pool } from '../config/db';
import { redis } from '../config/redis';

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
    await pool.query('SELECT 1');
    return { status: 'up', latencyMs: Date.now() - start };
  } catch (err: any) {
    return { status: 'down', latencyMs: Date.now() - start, details: err.message };
  }
}

async function checkRedis(): Promise<CheckResult> {
  const start = Date.now();
  try {
    const pong = await redis.ping();
    if (pong !== 'PONG') throw new Error(`Unexpected PING response: ${pong}`);
    return { status: 'up', latencyMs: Date.now() - start };
  } catch (err: any) {
    return { status: 'down', latencyMs: Date.now() - start, details: err.message };
  }
}

async function checkFetEngine(): Promise<CheckResult> {
  const start = Date.now();
  const engineRoot = path.resolve(process.cwd(), 'fet-engine');
  const binaryPath = path.join(engineRoot, 'bin', 'fet-cl');
  const libPath = path.join(engineRoot, 'lib');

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

// 1. Lightweight liveness probe (set this as Render's Health Check Path)
healthRouter.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    uptimeSec: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// 2. Deep readiness probe (verifies DB, Redis, fet-cl binary, and RAM)
healthRouter.get('/health/ready', async (_req: Request, res: Response) => {
  const [postgres, redisCheck, fetEngine] = await Promise.all([
    checkPostgres(),
    checkRedis(),
    checkFetEngine(),
  ]);

  const allUp =
    postgres.status === 'up' &&
    redisCheck.status === 'up' &&
    fetEngine.status === 'up';

  const mem = process.memoryUsage();

  res.status(allUp ? 200 : 503).json({
    status: allUp ? 'ready' : 'degraded',
    uptimeSec: Math.round(process.uptime()),
    memoryMb: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
    },
    checks: {
      postgres,
      redis: redisCheck,
      fetEngine,
    },
    timestamp: new Date().toISOString(),
  });
});
