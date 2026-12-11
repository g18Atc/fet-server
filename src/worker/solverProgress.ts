export type SolverLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type SolveJobStreamStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'DONE'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMEOUT';

export type SolveStreamEventType =
  | 'progress'
  | 'log'
  | 'status'
  | 'complete'
  | 'timeout'
  | 'error'
  | 'heartbeat';

export interface SolverLogEntry {
  id: string;
  timestamp: string;
  level: SolverLogLevel;
  message: string;
  stage?: number;
}

export interface UnplacedActivityDiagnostic {
  id: string;
  activityId: number;
  subject: string;
  teachers: string[];
  students: string[];
  duration: number;
  tags?: string[];
  reason?: string;
}

export interface PartialScheduleSnapshot {
  highestStage: number;
  totalActivities: number;
  days: string[];
  hours: string[];
  allocations: unknown[];
  unplacedActivities: UnplacedActivityDiagnostic[];
}

export interface SolverProgressEvent {
  type: SolveStreamEventType;
  jobId: string;
  status: SolveJobStreamStatus;
  placedActivities: number;
  totalActivities: number;
  highestStage: number;
  elapsedSeconds: number;
  elapsedMs: number;
  updatedAt: string;
  startedAt?: string;
  softConflictWeight?: number | null;
  error?: string | null;
  log?: SolverLogEntry;
  logs?: SolverLogEntry[];
  partialSchedule?: PartialScheduleSnapshot | null;
  unplacedActivityIds?: number[];
  unplacedActivities?: UnplacedActivityDiagnostic[];
}

export interface ParsedProgressLine {
  placedActivities?: number;
  totalActivities?: number;
  stage?: number;
  elapsedSeconds?: number;
  level: SolverLogLevel;
}

const MAX_RETAINED_LOGS = 200;

export const TERMINAL_JOB_STATUSES = new Set<string>(['DONE', 'FAILED', 'CANCELLED', 'TIMEOUT']);

export function isTerminalJobStatus(status: string): boolean {
  return TERMINAL_JOB_STATUSES.has(status.toUpperCase());
}

/**
 * Parses a single line of `fet-cl --verbose=true` stdout/stderr for progress metrics.
 */
export function parseVerboseProgressLine(rawLine: string): ParsedProgressLine {
  const line = rawLine.trim();
  const result: ParsedProgressLine = { level: 'info' };

  const lower = line.toLowerCase();
  if (lower.includes('error') || lower.includes('impossible') || lower.includes('failed')) {
    result.level = 'error';
  } else if (lower.includes('warning') || lower.includes('time exceeded') || lower.includes('timeout')) {
    result.level = 'warn';
  }

  // Elapsed seconds patterns: "At time 12 s", "Time: 12.5s", "Elapsed: 4 s", "12 s elapsed"
  const timeMatch =
    line.match(/(?:at\s+time|time|elapsed)\s*[:=]?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:s|sec|seconds)\b/i) ??
    line.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:s|sec|seconds)\s+elapsed\b/i);
  if (timeMatch) {
    result.elapsedSeconds = Number(timeMatch[1]);
  }

  // Placed / total patterns: "Placed 42 of 100 activities", "placed 42/100"
  const ratioMatch = line.match(
    /(?:placed(?:\s+activities)?|max(?:imum)?\s+placed(?:\s+activities)?)\s*[:=]?\s*(\d+)\s*(?:\/|of)\s*(\d+)/i
  );
  if (ratioMatch) {
    result.placedActivities = Number(ratioMatch[1]);
    result.totalActivities = Number(ratioMatch[2]);
  } else {
    const placedMatch =
      line.match(/(?:max(?:imum)?\s+placed\s+activities|placed\s+activities|activities\s+placed)\s*[:=]?\s*(\d+)/i) ??
      line.match(/\bplaced\s+(\d+)\s+activit/i) ??
      line.match(/\b(\d+)\s+activities?\s+placed\b/i);
    if (placedMatch) {
      result.placedActivities = Number(placedMatch[1]);
    }
  }

  // Stage patterns: "Stage 12", "Highest stage: 12", "At stage 12", "Max placed activities: 42"
  const stageMatch =
    line.match(/(?:highest\s+stage|max(?:imum)?\s+stage|at\s+stage|stage)\s*[:=]?\s*(\d+)/i);
  if (stageMatch) {
    result.stage = Number(stageMatch[1]);
  }

  return result;
}

/**
 * Stateful line-buffered tracker for `fet-cl --verbose=true` output chunks.
 */
export function createSolverProgressTracker(options: {
  jobId: string;
  totalActivities?: number;
  startTimeMs?: number;
}) {
  const startTimeMs = options.startTimeMs ?? Date.now();
  const startedAt = new Date(startTimeMs).toISOString();
  let totalActivities = Math.max(0, Math.trunc(options.totalActivities ?? 0));
  let placedActivities = 0;
  let highestStage = 0;
  let elapsedMs = 0;
  let stdoutBuffer = '';
  let stderrBuffer = '';
  let seq = 0;
  const logs: SolverLogEntry[] = [];

  function recordLine(rawLine: string, isStderr: boolean) {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    const parsed = parseVerboseProgressLine(trimmed);
    if (parsed.totalActivities !== undefined && parsed.totalActivities > 0) {
      totalActivities = Math.max(totalActivities, parsed.totalActivities);
    }
    if (parsed.placedActivities !== undefined) {
      placedActivities = Math.max(0, parsed.placedActivities);
      if (parsed.stage === undefined && parsed.placedActivities > highestStage) {
        highestStage = parsed.placedActivities;
      }
    }
    if (parsed.stage !== undefined) {
      highestStage = Math.max(highestStage, parsed.stage);
    }
    if (parsed.elapsedSeconds !== undefined) {
      elapsedMs = Math.max(elapsedMs, Math.round(parsed.elapsedSeconds * 1000));
    } else {
      elapsedMs = Math.max(elapsedMs, Date.now() - startTimeMs);
    }

    seq += 1;
    const entry: SolverLogEntry = {
      id: `${options.jobId}-${seq}`,
      timestamp: new Date().toISOString(),
      level: isStderr && parsed.level === 'info' ? 'warn' : parsed.level,
      message: trimmed,
      ...(highestStage > 0 ? { stage: highestStage } : {}),
    };
    logs.push(entry);
    if (logs.length > MAX_RETAINED_LOGS) {
      logs.shift();
    }
  }

  function pushChunk(chunk: Buffer | string, source: 'stdout' | 'stderr' = 'stdout') {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const combined = (source === 'stderr' ? stderrBuffer : stdoutBuffer) + text;
    const parts = combined.split(/\r?\n/);
    const remainder = parts.pop() ?? '';
    if (source === 'stderr') {
      stderrBuffer = remainder;
    } else {
      stdoutBuffer = remainder;
    }
    for (const line of parts) {
      recordLine(line, source === 'stderr');
    }
  }

  function flush() {
    if (stdoutBuffer.trim()) {
      recordLine(stdoutBuffer, false);
      stdoutBuffer = '';
    }
    if (stderrBuffer.trim()) {
      recordLine(stderrBuffer, true);
      stderrBuffer = '';
    }
  }

  function snapshot(
    status: SolveJobStreamStatus,
    overrides: Partial<SolverProgressEvent> = {}
  ): SolverProgressEvent {
    const nowMs = Date.now();
    const effectiveElapsedMs = Math.max(elapsedMs, nowMs - startTimeMs);
    const type: SolveStreamEventType =
      overrides.type ??
      (status === 'DONE'
        ? 'complete'
        : status === 'TIMEOUT'
          ? 'timeout'
          : status === 'FAILED'
            ? 'error'
            : status === 'CANCELLED'
              ? 'status'
              : 'progress');

    return {
      type,
      jobId: options.jobId,
      status,
      placedActivities,
      totalActivities,
      highestStage,
      elapsedMs: effectiveElapsedMs,
      elapsedSeconds: Number((effectiveElapsedMs / 1000).toFixed(2)),
      startedAt,
      updatedAt: new Date(nowMs).toISOString(),
      logs: [...logs],
      ...overrides,
    };
  }

  return {
    pushChunk,
    flush,
    snapshot,
    getState: () => ({
      placedActivities,
      totalActivities,
      highestStage,
      elapsedMs: Math.max(elapsedMs, Date.now() - startTimeMs),
      logs: [...logs],
    }),
  };
}
