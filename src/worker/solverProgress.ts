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

export interface InitialActivityOrderEntry {
  activityId: number;
  duration?: number;
  teachers?: string[];
  students?: string[];
  subject?: string;
  nIncompatible?: number;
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
  initialActivityOrder?: InitialActivityOrderEntry[];
  log?: SolverLogEntry;
  logs?: SolverLogEntry[];
  controlState?: 'running' | 'paused';
  recoverySnapshots?: Record<string, unknown>;
  selectedSnapshot?: string | null;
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

function normalizeWhitespace(value: string): string {
  let out = '';
  let inSpace = true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const isWs =
      code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
    if (isWs) {
      if (!inSpace) {
        out += ' ';
        inSpace = true;
      }
    } else {
      out += value[i];
      inSpace = false;
    }
  }
  return out.endsWith(' ') ? out.slice(0, -1) : out;
}

/**
 * Parses a single line of `fet-cl --verbose=true` stdout/stderr for progress metrics.
 */
export function parseVerboseProgressLine(rawLine: string): ParsedProgressLine {
  const line = normalizeWhitespace(rawLine);
  const result: ParsedProgressLine = { level: 'info' };

  const lower = line.toLowerCase();
  if (lower.includes('error') || lower.includes('impossible') || lower.includes('failed')) {
    result.level = 'error';
  } else if (lower.includes('warning') || lower.includes('time exceeded') || lower.includes('timeout')) {
    result.level = 'warn';
  }

  // Elapsed seconds patterns: "At time 12 s", "Time: 12.5s", "Elapsed: 4 s", "12 s elapsed"
  const timeMatch =
    line.match(/\b(?:at time|time|elapsed)(?: ?[:=] ?| )(\d{1,12}(?:\.\d{1,6})?) ?(?:seconds|sec|s)\b/i) ??
    line.match(/\b(\d{1,12}(?:\.\d{1,6})?) ?(?:seconds|sec|s) elapsed\b/i);
  if (timeMatch) {
    result.elapsedSeconds = Number(timeMatch[1]);
  }

  // fet-cl reports the current placement cursor during backtracking.
  const cursor = line.match(/\badded_act\s*==\s*(\d{1,12})\b/i);
  if (cursor) result.placedActivities = Number(cursor[1]);

  // Placed / total patterns: "Placed 42 of 100 activities", "placed 42/100"
  const ratioMatch = line.match(
    /\b(?:max(?:imum)? placed(?: activities)?|placed(?: activities)?)(?: ?[:=] ?| )(\d{1,12})(?: ?\/ ?| of )(\d{1,12})\b/i
  );
  if (ratioMatch) {
    result.placedActivities = Number(ratioMatch[1]);
    result.totalActivities = Number(ratioMatch[2]);
  } else {
    const placedMatch =
      line.match(
        /\b(?:max(?:imum)? placed activities|placed activities|activities placed)(?: ?[:=] ?| )(\d{1,12})\b/i
      ) ??
      line.match(/\bplaced (\d{1,12}) activit/i) ??
      line.match(/\b(\d{1,12}) activities? placed\b/i);
    if (placedMatch && !cursor) {
      result.placedActivities = Number(placedMatch[1]);
    }
  }

  // Stage patterns: "Stage 12", "Highest stage: 12", "At stage 12", "Max placed activities: 42"
  const stageMatch = line.match(
    /\b(?:highest stage|max(?:imum)? stage|at stage|stage)(?: ?[:=] ?| )(\d{1,12})\b/i
  );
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
  activities?: Array<{ id: number; duration: number; teachers: string[]; students: string[]; subject: string }>;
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
  const initialActivityOrder: InitialActivityOrderEntry[] = [];
  const orderedIds = new Set<number>();
  const activityMap = new Map((options.activities ?? []).map(a => [a.id, a]));

  function recordLine(rawLine: string, isStderr: boolean) {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    const incompat = trimmed.match(/\bnIncompatible\s*[:=]+\s*(\d+)/i);
    const activityId = trimmed.match(/\b(?:activity(?:\s+id)?|id)\s*[:=]+\s*(\d+)/i);
    if (incompat && activityId) {
      const id = Number(activityId[1]);
      if (!orderedIds.has(id)) {
        orderedIds.add(id);
        const activity = activityMap.get(id);
        initialActivityOrder.push({
          activityId: id, nIncompatible: Number(incompat[1]),
          ...(activity ? { duration: activity.duration, teachers: activity.teachers,
            students: activity.students, subject: activity.subject } : {}),
        });
      }
    }
    const parsed = parseVerboseProgressLine(trimmed);
    if (parsed.totalActivities !== undefined && parsed.totalActivities > 0) {
      totalActivities = Math.max(totalActivities, parsed.totalActivities);
    }
    if (parsed.placedActivities !== undefined) {
      placedActivities = Math.min(totalActivities || Infinity, Math.max(0, parsed.placedActivities));
      if (parsed.stage === undefined && parsed.placedActivities > highestStage) {
        highestStage = placedActivities;
      }
    }
    if (parsed.stage !== undefined) {
      highestStage = Math.min(totalActivities || Infinity, Math.max(highestStage, parsed.stage));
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
      initialActivityOrder: [...initialActivityOrder],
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
      initialActivityOrder: [...initialActivityOrder],
    }),
  };
}
