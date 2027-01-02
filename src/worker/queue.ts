import { Queue } from 'bullmq';
import * as path from 'path';
import { redis } from '../config/redis';
import type { EnrichedTimetableResult, ScheduledSlot, SoftConflictsReport } from '../xml/fetParser';
import type {
  PartialScheduleSnapshot,
  SolverLogEntry,
  InitialActivityOrderEntry,
  UnplacedActivityDiagnostic,
} from './solverProgress';

export const FET_QUEUE_NAME = 'fet-generation-queue';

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
  partialSchedule?: PartialScheduleSnapshot | null;
  unplacedActivityIds?: number[];
  unplacedActivities?: UnplacedActivityDiagnostic[];
  highestStage?: number;
  placedActivities?: number;
  totalActivities?: number;
  structuredLogs?: SolverLogEntry[];
  initialActivityOrder?: InitialActivityOrderEntry[];
}

export function resolveFetEnginePaths() {
  const engineRoot = path.resolve(process.cwd(), 'fet-engine');
  const binaryPath = process.env.FET_CL_PATH || path.join(engineRoot, 'bin', 'fet-cl');
  const libPath = path.join(engineRoot, 'lib');
  return { engineRoot, binaryPath, libPath };
}

function resolveStubbedTestQueue(): Queue<FetJobData, FetJobResult> | null {
  try {
    const workerModulePath = require.resolve('./fetWorker');
    const cachedWorker = require.cache[workerModulePath];
    if (cachedWorker?.loaded && cachedWorker.exports?.fetQueue) {
      return cachedWorker.exports.fetQueue as Queue<FetJobData, FetJobResult>;
    }
  } catch {
    // Ignore when fetWorker has not been built or stubbed in require.cache
  }
  return null;
}

export const fetQueue: Queue<FetJobData, FetJobResult> =
  resolveStubbedTestQueue() ??
  new Queue<FetJobData, FetJobResult>(FET_QUEUE_NAME, {
    connection: redis,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { age: 3600, count: 100 },
      removeOnFail: { age: 86400, count: 200 },
    },
  });
