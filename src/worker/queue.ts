import { Queue } from 'bullmq';
import * as path from 'path';
import { redis } from '../config/redis';
import type { EnrichedTimetableResult, ScheduledSlot, SoftConflictsReport } from '../xml/fetParser';
import type {
  PartialScheduleSnapshot,
  SolverLogEntry,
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
