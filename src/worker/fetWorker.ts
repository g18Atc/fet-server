import { Queue, Worker, Job } from 'bullmq';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { isRedisReady, redis, withTimeout } from '../config/redis';
import { pool } from '../config/db';
import { persistSolvedAllocations } from '../services/projectService';
import { ImportedFetDocument, parseFetInputXml } from '../xml/fetImporter';
import {
  cancelActiveFetProcess,
  FetJobCancelledError,
  markFetJobActive,
  markFetJobFinished,
  trackActiveFetProcess,
} from './processControl';
import { reconcileOrphanedRunningJobs as reconcileRunningJobs } from './jobRecovery';
import {
  buildEnrichedTimetable,
  EnrichedTimetableResult,
  parseActivitiesXml,
  ScheduledSlot,
  SoftConflictsReport,
} from '../xml/fetParser';

export const FET_QUEUE_NAME = 'fet-generation-queue';
const MAX_LOG_BYTES = 32 * 1024;

export interface RandomSeedConfig {
  s10: number;
  s11: number;
  s12: number;
  s20: number;
  s21: number;
  s22: number;
}

export interface FetJobData {
  jobId: string;
  projectId?: string;
  rawXml: string;
  timeLimitSeconds?: number;
  randomSeed?: RandomSeedConfig;
}

export interface FetJobResult {
  schedule: ScheduledSlot[];
  views: EnrichedTimetableResult['views'];
  summary: EnrichedTimetableResult['summary'];
  softConflicts: SoftConflictsReport;
  rawActivitiesXml: string;
  logs: string;
}

export function resolveFetEnginePaths() {
  const engineRoot = path.resolve(process.cwd(), 'fet-engine');
  const binaryPath = process.env.FET_CL_PATH || path.join(engineRoot, 'bin', 'fet-cl');
  const libPath = path.join(engineRoot, 'lib');
  return { engineRoot, binaryPath, libPath };
}

export const fetQueue = new Queue<FetJobData, FetJobResult>(FET_QUEUE_NAME, {
  connection: redis,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: { age: 3600, count: 100 },
    removeOnFail: { age: 86400, count: 200 },
  },
});

function appendCappedLog(current: string, chunk: Buffer): string {
  const combined = current + chunk.toString('utf8');
  if (combined.length <= MAX_LOG_BYTES) {
    return combined;
  }
  return combined.slice(combined.length - MAX_LOG_BYTES);
}

function runFetBinary(
  jobId: string,
  inputPath: string,
  outputDir: string,
  timeLimitSec = 45,
  randomSeed?: RandomSeedConfig
): Promise<string> {
  return new Promise((resolve, reject) => {
    const { binaryPath, libPath } = resolveFetEnginePaths();
    const timeoutMs = (timeLimitSec + 15) * 1000;

    const args = [
      `--inputfile=${inputPath}`,
      `--outputdir=${outputDir}`,
      `--timelimitseconds=${timeLimitSec}`,
    ];

    if (randomSeed) {
      args.push(
        `--randomseeds10=${randomSeed.s10}`,
        `--randomseeds11=${randomSeed.s11}`,
        `--randomseeds12=${randomSeed.s12}`,
        `--randomseeds20=${randomSeed.s20}`,
        `--randomseeds21=${randomSeed.s21}`,
        `--randomseeds22=${randomSeed.s22}`
      );
    }

    const child = spawn(binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        QT_QPA_PLATFORM: 'offscreen',
        LD_LIBRARY_PATH: `${libPath}:${process.env.LD_LIBRARY_PATH || ''}`,
      },
    });

    let logs = '';
    const active = trackActiveFetProcess(jobId, child);
    const watchdog = setTimeout(() => {
      active.terminate(new Error(`fet-cl timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      logs = appendCappedLog(logs, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      logs = appendCappedLog(logs, chunk);
    });

    child.on('error', (err) => {
      clearTimeout(watchdog);
      if (active.reason) {
        reject(new Error(`${active.reason.message}:\n${logs}`, { cause: active.reason }));
        return;
      }
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(watchdog);
      if (active.reason) {
        reject(new Error(`${active.reason.message}:\n${logs}`, { cause: active.reason }));
      } else if (code === 0) {
        resolve(logs);
      } else {
        reject(new Error(`fet-cl exited with code ${code}:\n${logs}`));
      }
    });
  });
}

async function findOutputFiles(outputDir: string): Promise<{
  activitiesXmlPath: string | null;
  softConflictsPath: string | null;
}> {
  let activitiesXmlPath: string | null = null;
  let softConflictsPath: string | null = null;

  const defaultActivities = path.join(outputDir, 'timetables', 'input', 'input_activities.xml');
  const defaultConflicts = path.join(
    outputDir,
    'timetables',
    'input',
    'input_soft_conflicts.txt'
  );

  try {
    await fs.access(defaultActivities);
    activitiesXmlPath = defaultActivities;
  } catch {
    // Fallback recursive scan below
  }
  try {
    await fs.access(defaultConflicts);
    softConflictsPath = defaultConflicts;
  } catch {
    // Optional file
  }

  if (activitiesXmlPath && softConflictsPath) {
    return { activitiesXmlPath, softConflictsPath };
  }

  const stack = [outputDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        if (!activitiesXmlPath && entry.name.endsWith('_activities.xml')) {
          activitiesXmlPath = fullPath;
        } else if (!softConflictsPath && entry.name.endsWith('_soft_conflicts.txt')) {
          softConflictsPath = fullPath;
        }
      }
    }
  }

  return { activitiesXmlPath, softConflictsPath };
}

export function startFetWorker() {
  const worker = new Worker<FetJobData, FetJobResult>(
    FET_QUEUE_NAME,
    async (job: Job<FetJobData, FetJobResult>) => {
      const { jobId, projectId, rawXml, timeLimitSeconds = 45, randomSeed } = job.data;
      const workDir = path.join(os.tmpdir(), 'fet_jobs', jobId);
      const inputFile = path.join(workDir, 'input.fet');
      const outputDir = path.join(workDir, 'out');

      markFetJobActive(jobId);
      try {
        await pool.query(
          `UPDATE timetable_jobs SET status = 'RUNNING', updated_at = NOW() WHERE id = $1`,
          [jobId]
        );
        await fs.mkdir(outputDir, { recursive: true });
        await fs.writeFile(inputFile, rawXml, 'utf-8');

        const stdout = await runFetBinary(
          jobId,
          inputFile,
          outputDir,
          timeLimitSeconds,
          randomSeed
        );

        const { activitiesXmlPath, softConflictsPath } = await findOutputFiles(outputDir);
        if (!activitiesXmlPath) {
          throw new Error('fet-cl completed without generating an *_activities.xml output file');
        }

        const activitiesXml = await fs.readFile(activitiesXmlPath, 'utf-8');
        const rawSlots = parseActivitiesXml(activitiesXml);

        let softConflictsTxt: string | null = null;
        if (softConflictsPath) {
          softConflictsTxt = await fs.readFile(softConflictsPath, 'utf-8').catch(() => null);
        }

        let importedInput: ImportedFetDocument | null = null;
        try {
          importedInput = parseFetInputXml(rawXml);
        } catch {
          // Non-fatal: continue with rawSlots if input metadata couldn't be parsed
        }

        const enriched = buildEnrichedTimetable(rawSlots, importedInput, softConflictsTxt);

        const resultPayload: FetJobResult = {
          ...enriched,
          rawActivitiesXml: activitiesXml,
          logs: stdout,
        };

        await pool.query(
          `UPDATE timetable_jobs
           SET status = 'DONE',
               result = $1,
               soft_conflict_weight = $2,
               error = NULL,
               updated_at = NOW()
           WHERE id = $3`,
          [JSON.stringify(resultPayload), enriched.summary.softConflictWeight, jobId]
        );

        await persistSolvedAllocations(jobId, projectId, enriched.schedule).catch((allocErr) => {
          console.warn(`Failed to persist normalized allocations for job ${jobId}:`, allocErr);
        });

        // Cache completed timetable in Redis for 24 hours (best-effort)
        if (isRedisReady()) {
          try {
            await withTimeout(
              redis.set(`timetable:${jobId}`, JSON.stringify(resultPayload), 'EX', 86400),
              1500,
              'Redis cache write'
            );
          } catch (cacheErr: any) {
            console.warn(`Redis cache write skipped for job ${jobId}:`, cacheErr.message);
          }
        }

        return resultPayload;
      } catch (err: any) {
        const status = err?.cause instanceof FetJobCancelledError ? 'CANCELLED' : 'FAILED';
        await pool.query(
          `UPDATE timetable_jobs SET status = $1, error = $2, updated_at = NOW() WHERE id = $3`,
          [status, err.message || 'Unknown solver error', jobId]
        );
        throw err;
      } finally {
        // Always clean up temp directory to protect ephemeral disk
        try {
          await fs.rm(workDir, { recursive: true, force: true });
        } finally {
          markFetJobFinished(jobId);
        }
      }
    },
    {
      connection: redis,
      concurrency: 1, // Strict cap for Render Free 512MB RAM
      lockDuration: 660_000,
      lockRenewTime: 30_000,
    }
  );

  worker.on('error', (err) => {
    console.error('BullMQ worker error:', err);
  });

  worker.on('failed', (job, err) => {
    console.error(`FET job ${job?.id ?? 'unknown'} failed:`, err.message);
  });

  return worker;
}

export async function reconcileOrphanedRunningJobs(): Promise<number> {
  return reconcileRunningJobs(
    (sql, params) => pool.query(sql, params),
    async () => {
      const activeJobs = await fetQueue.getJobs(['active'], 0, -1);
      return activeJobs.map((job) => ({
        id: String(job.id),
        data: { jobId: job.data.jobId },
      }));
    }
  );
}
