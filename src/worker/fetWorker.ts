import { controlKey, decodeStopChoice } from './solverControl';
import { recoverAvailableSnapshots } from './recoverySnapshots';
import { Worker, Job } from 'bullmq';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { isRedisReady, redis, withTimeout } from '../config/redis';
import { pool } from '../config/db';
import { recordSolveOutcome } from '../config/metrics';
import { createChildLogger, logError } from '../config/logger';
import { resolveWorkerConcurrency } from './workerConfig';
import {
  FET_QUEUE_NAME,
  fetQueue,
  resolveFetEnginePaths,
  type FetJobData,
  type FetJobResult,
  type RandomSeedConfig,
} from './queue';

export { FET_QUEUE_NAME, fetQueue, resolveFetEnginePaths, resolveWorkerConcurrency };
export type { FetJobData, FetJobResult, RandomSeedConfig };
import { persistSolvedAllocations } from '../services/projectService';
import { dispatchProjectWebhooks } from '../services/webhookService';
import { ImportedFetDocument, parseFetInputXml } from '../xml/fetImporter';
import { buildEnrichedTimetable, parseActivitiesXml, parseSoftConflictsTxt } from '../xml/fetParser';
import { assertFetReferences } from '../xml/fetReferences';
import {
  cancelActiveFetProcess,
  FetJobCancelledError,
  markFetJobActive,
  markFetJobFinished,
  trackActiveFetProcess,
} from './processControl';
import { reconcileOrphanedRunningJobs as reconcileRunningJobs } from './jobRecovery';
import {
  findHighestStageTimetableFile,
  parseHighestStageSnapshot,
} from './highestStageParser';
import { publishJobEvent } from './jobProgressBus';
import { createSolverProgressTracker } from './solverProgress';
import { cancellationKey } from './cancellation';
import { validatePlacements } from './validatePlacements';

const MAX_LOG_BYTES = 32 * 1024;
const PROGRESS_PUBLISH_INTERVAL_MS = 500;

export class FetJobTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetJobTimeoutError';
  }
}

export function isTimeoutFailure(err: unknown, logs = ''): boolean {
  if (err instanceof FetJobTimeoutError) return true;
  const cause = err && typeof err === 'object' ? (err as { cause?: unknown }).cause : undefined;
  if (cause instanceof FetJobTimeoutError) return true;
  const message = `${err instanceof Error ? err.message : String(err)}\n${logs}`.toLowerCase();
  return (
    message.includes('timed out') ||
    message.includes('time limit exceeded') ||
    message.includes('time exceeded') ||
    message.includes('maximum time')
  );
}

export function buildFetArgs(
  inputPath: string,
  outputDir: string,
  timeLimitSec = 45,
  randomSeed?: RandomSeedConfig
): string[] {
  const args = [
    `--inputfile=${inputPath}`,
    `--outputdir=${outputDir}`,
    `--timelimitseconds=${timeLimitSec}`,
    '--verbose=true',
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

  return args;
}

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
  randomSeed?: RandomSeedConfig,
  tracker?: ReturnType<typeof createSolverProgressTracker>
): Promise<string> {
  return new Promise((resolve, reject) => {
    const { binaryPath, libPath } = resolveFetEnginePaths();
    const timeoutMs = (timeLimitSec + 15) * 1000;
    const args = buildFetArgs(inputPath, outputDir, timeLimitSec, randomSeed);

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
    let checkingCancellation = false;
    let controlState: 'running' | 'paused' = 'running';
    const checkCancellation = async () => {
      if (checkingCancellation || !isRedisReady()) return;
      checkingCancellation = true;
      try {
        const requested = await withTimeout(redis.get(cancellationKey(jobId)), 1500, 'Read cancellation');
        if (requested) {
          active.terminate(new FetJobCancelledError(jobId, decodeStopChoice(requested)));
          return;
        }
        const desired = await withTimeout(redis.get(controlKey(jobId)), 1500, 'Read solver control');
        if (process.platform !== 'win32' && !active.reason) {
          if (desired === 'paused' && controlState === 'running' && child.kill('SIGSTOP')) controlState = 'paused';
          if (desired === 'running' && controlState === 'paused' && child.kill('SIGCONT')) controlState = 'running';
        }
      } catch {
        // Retry on the next tick if Redis temporarily disconnects.
      } finally {
        checkingCancellation = false;
      }
    };
    const cancellationTimer = setInterval(() => void checkCancellation(), 500);
    void checkCancellation();
    const watchdog = setTimeout(() => {
      active.terminate(new FetJobTimeoutError(`fet-cl timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    const progressTimer = tracker
      ? setInterval(() => {
          void publishJobEvent(jobId, tracker.snapshot('RUNNING', { controlState }));
        }, PROGRESS_PUBLISH_INTERVAL_MS)
      : null;

    const clearTimers = () => {
      clearInterval(cancellationTimer);
      clearTimeout(watchdog);
      if (progressTimer) clearInterval(progressTimer);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      logs = appendCappedLog(logs, chunk);
      tracker?.pushChunk(chunk, 'stdout');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      logs = appendCappedLog(logs, chunk);
      tracker?.pushChunk(chunk, 'stderr');
    });

    child.on('error', (err) => {
      clearTimers();
      tracker?.flush();
      if (active.reason) {
        reject(new Error(`${active.reason.message}:\n${logs}`, { cause: active.reason }));
        return;
      }
      reject(err);
    });

    child.on('close', (code) => {
      clearTimers();
      tracker?.flush();
      if (active.reason) {
        reject(new Error(`${active.reason.message}:\n${logs}`, { cause: active.reason }));
      } else if (code === 0) {
        resolve(logs);
      } else {
        const message = `fet-cl exited with code ${code}:\n${logs}`;
        if (isTimeoutFailure(message, logs)) {
          reject(new Error(message, { cause: new FetJobTimeoutError(message) }));
          return;
        }
        reject(new Error(message));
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

export function startFetWorker(options?: { concurrency?: number }) {
  const concurrency = options?.concurrency ?? resolveWorkerConcurrency();
  const worker = new Worker<FetJobData, FetJobResult>(
    FET_QUEUE_NAME,
    async (job: Job<FetJobData, FetJobResult>) => {
      const { jobId, projectId, rawXml, timeLimitSeconds = 45, randomSeed } = job.data;
      const jobLog = createChildLogger({ jobId, projectId: projectId ?? null });
      const workDir = path.join(os.tmpdir(), 'fet_jobs', jobId);
      const inputFile = path.join(workDir, 'input.fet');
      const outputDir = path.join(workDir, 'out');

      let importedInput: ImportedFetDocument | null = null;
      try {
        importedInput = parseFetInputXml(rawXml);
      } catch (err) {
        jobLog.warn({ error: String(err) }, 'input_metadata_parse_failed');
      }
      const totalActivities =
        importedInput?.activities.filter((activity) => activity.active !== false).length ?? 0;
      const tracker = createSolverProgressTracker({ jobId, totalActivities, 
          activities: importedInput?.activities,});
      const solveStartedAt = Date.now();

      markFetJobActive(jobId);
      try {
        await pool.query(
          `UPDATE timetable_jobs SET status = 'RUNNING', updated_at = NOW() WHERE id = $1`,
          [jobId]
        );
        await publishJobEvent(jobId, tracker.snapshot('RUNNING', { type: 'status' }));
        if (!importedInput) throw new Error('Invalid FET input XML');
        assertFetReferences(importedInput);
        await fs.mkdir(outputDir, { recursive: true });
        await fs.writeFile(inputFile, rawXml, 'utf-8');

        const stdout = await runFetBinary(
          jobId,
          inputFile,
          outputDir,
          timeLimitSeconds,
          randomSeed,
          tracker
        );

        const { activitiesXmlPath, softConflictsPath } = await findOutputFiles(outputDir);
        if (!activitiesXmlPath) {
          throw new Error('fet-cl completed without generating an *_activities.xml output file');
        }

        const activitiesXml = await fs.readFile(activitiesXmlPath, 'utf-8');
        const rawSlots = parseActivitiesXml(activitiesXml);
        const placements = validatePlacements(rawSlots, importedInput);
        if (!placements.complete) {
          throw new FetJobTimeoutError('Solver output is incomplete or contains invalid placements');
        }

        let softConflictsTxt: string | null = null;
        if (softConflictsPath) {
          softConflictsTxt = await fs.readFile(softConflictsPath, 'utf-8').catch(() => null);
        }

        const enriched = buildEnrichedTimetable(rawSlots, importedInput, softConflictsTxt);
        const state = tracker.getState();

        const resultPayload: FetJobResult = {
          ...enriched,
          rawActivitiesXml: activitiesXml,
          logs: stdout,
          highestStage: Math.max(state.highestStage, enriched.schedule.length),
          placedActivities: enriched.schedule.length,
          totalActivities: Math.max(totalActivities, enriched.schedule.length),
          structuredLogs: state.logs,
          initialActivityOrder: state.initialActivityOrder,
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
          jobLog.warn(
            { error: String(allocErr?.message || allocErr) },
            'allocation_persist_failed'
          );
        });

        const durationSec = (Date.now() - solveStartedAt) / 1000;
        recordSolveOutcome('DONE', durationSec, enriched.summary.softConflictWeight);
        jobLog.info(
          {
            durationSec,
            scheduledCount: enriched.schedule.length,
            softConflictWeight: enriched.summary.softConflictWeight,
          },
          'fet_job_completed'
        );

        await publishJobEvent(
          jobId,
          tracker.snapshot('DONE', {
            type: 'complete',
            placedActivities: enriched.schedule.length,
            totalActivities: Math.max(totalActivities, enriched.schedule.length),
            highestStage: Math.max(state.highestStage, enriched.schedule.length),
            softConflictWeight: enriched.summary.softConflictWeight,
          })
        );

        // Cache completed timetable in Redis for 24 hours (best-effort)
        if (isRedisReady()) {
          try {
            await withTimeout(
              redis.set(`timetable:${jobId}`, JSON.stringify(resultPayload), 'EX', 86400),
              1500,
              'Redis cache write'
            );
          } catch (cacheErr: any) {
            jobLog.warn({ error: cacheErr.message }, 'redis_cache_write_skipped');
          }
        }

        if (projectId) {
          dispatchProjectWebhooks(projectId, 'job.completed', {
            jobId,
            status: 'DONE',
            placedActivities: enriched.schedule.length,
            softConflictWeight: enriched.summary.softConflictWeight,
          }).catch((hookErr: unknown) => {
            jobLog.warn(
              {
                event: 'job.completed',
                error: hookErr instanceof Error ? hookErr.message : String(hookErr),
              },
              'webhook_dispatch_skipped'
            );
          });
        }

        return resultPayload;
      } catch (err: any) {
        const isCancelled = err?.cause instanceof FetJobCancelledError;
        const isTimeout = !isCancelled && isTimeoutFailure(err);
        const status = isCancelled ? 'CANCELLED' : isTimeout ? 'TIMEOUT' : 'FAILED';
        const errorMessage = err?.message || 'Unknown solver error';
        const durationSec = (Date.now() - solveStartedAt) / 1000;
        recordSolveOutcome(status, durationSec);
        jobLog.warn({ status, durationSec, error: errorMessage }, 'fet_job_ended_unsuccessful');
        const state = tracker.getState();

        if (isTimeout || isCancelled) {
          const snapshots = await recoverAvailableSnapshots(outputDir, importedInput);
          const choice: 'current' | 'highest' = err?.cause instanceof FetJobCancelledError ? err.cause.recoveryChoice : 'highest';
          const recovery = snapshots[choice] ?? snapshots.highest ?? snapshots.current;
          const { softConflictsPath } = await findOutputFiles(outputDir).catch(() => ({ softConflictsPath: null }));
          const reportText = softConflictsPath ? await fs.readFile(softConflictsPath, 'utf-8').catch(() => '') : '';
          const partialPayload = {
            softConflicts: parseSoftConflictsTxt(reportText),
            recoverySnapshots: snapshots,
            selectedSnapshot: recovery?.choice ?? null,
            partialSchedule: recovery?.partialSchedule ?? null,
            unplacedActivityIds: recovery?.unplacedActivityIds ?? [],
            unplacedActivities: recovery?.unplacedActivities ?? [],
            highestStage: recovery?.highestStage ?? state.highestStage,
            placedActivities: recovery?.placedActivities ?? state.placedActivities,
            totalActivities: recovery?.totalActivities ?? totalActivities,
            logs: state.logs,
          };
          await pool.query(
            `UPDATE timetable_jobs SET status = $1, result = $2, error = $3,
             updated_at = NOW() WHERE id = $4`,
            [status, JSON.stringify(partialPayload), errorMessage, jobId]
          );
          if (projectId && recovery) {
            await persistSolvedAllocations(jobId, projectId, recovery.partialSchedule.allocations as import('../xml/fetParser').ScheduledSlot[])
              .catch((err) => jobLog.warn({error: String(err)}, 'partial_allocation_persist_failed'));
          }
          await publishJobEvent(jobId, tracker.snapshot(status, {
            type: isTimeout ? 'timeout' : 'status', error: errorMessage, ...partialPayload,
          }));
        } else {
          await pool.query(
            `UPDATE timetable_jobs SET status = $1, error = $2, updated_at = NOW() WHERE id = $3`,
            [status, errorMessage, jobId]
          );
          await publishJobEvent(jobId, tracker.snapshot(status, { type: 'error', error: errorMessage }));
        }
        if (projectId && !isCancelled) {
          dispatchProjectWebhooks(projectId, 'job.failed', {
            jobId,
            status,
            error: errorMessage,
          }).catch((hookErr: unknown) => {
            jobLog.warn(
              {
                event: 'job.failed',
                error: hookErr instanceof Error ? hookErr.message : String(hookErr),
              },
              'webhook_dispatch_skipped'
            );
          });
        }
        throw err;
      } finally {
        // Always clean up temp directory to protect ephemeral disk
        try {
          await fs.rm(workDir, { recursive: true, force: true });
        } finally {
          markFetJobFinished(jobId);
          if (isRedisReady()) {
            await withTimeout(redis.del(cancellationKey(jobId), controlKey(jobId)), 1500, 'Clear controls').catch(() => {});
          }
        }
      }
    },
    {
      connection: redis,
      concurrency,
      lockDuration: 660_000,
      lockRenewTime: 30_000,
    }
  );

  worker.on('error', (err) => {
    logError('bullmq_worker_error', { error: err.message });
  });

  worker.on('failed', (job, err) => {
    logError('fet_job_failed', {
      jobId: job?.data?.jobId ?? job?.id ?? null,
      projectId: job?.data?.projectId ?? null,
      error: err.message,
    });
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

