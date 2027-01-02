export interface QueueDepthCounts {
  waiting?: number;
  active?: number;
  completed?: number;
  failed?: number;
}

const httpRequestCounters = new Map<string, number>();
const jobOutcomeCounters: Record<string, number> = {
  DONE: 0,
  TIMEOUT: 0,
  FAILED: 0,
  CANCELLED: 0,
};

let solveDurationSumSeconds = 0;
let solveDurationCount = 0;
let lastSoftConflictWeight = 0;

export function recordHttpRequest(method: string, statusCode: number): void {
  const key = `${method.toUpperCase()}|${statusCode}`;
  httpRequestCounters.set(key, (httpRequestCounters.get(key) ?? 0) + 1);
}

export function recordSolveOutcome(
  status: 'DONE' | 'TIMEOUT' | 'FAILED' | 'CANCELLED',
  durationSeconds: number,
  softConflictWeight?: number | null
): void {
  jobOutcomeCounters[status] = (jobOutcomeCounters[status] ?? 0) + 1;
  if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
    solveDurationSumSeconds += durationSeconds;
    solveDurationCount += 1;
  }
  if (typeof softConflictWeight === 'number' && Number.isFinite(softConflictWeight)) {
    lastSoftConflictWeight = softConflictWeight;
  }
}

export function renderPrometheusMetrics(queueCounts?: QueueDepthCounts | null): string {
  const lines: string[] = [
    '# HELP fet_http_requests_total Total HTTP requests processed by method and status',
    '# TYPE fet_http_requests_total counter',
  ];

  const sortedHttpKeys = Array.from(httpRequestCounters.keys()).sort((a, b) => a.localeCompare(b));
  for (const key of sortedHttpKeys) {
    const [method, status] = key.split('|');
    lines.push(`fet_http_requests_total{method="${method}",status="${status}"} ${httpRequestCounters.get(key)}`);
  }

  lines.push(
    '# HELP fet_jobs_completed_total Total FET solver jobs finished by terminal status',
    '# TYPE fet_jobs_completed_total counter'
  );
  for (const status of ['DONE', 'TIMEOUT', 'FAILED', 'CANCELLED']) {
    lines.push(`fet_jobs_completed_total{status="${status}"} ${jobOutcomeCounters[status] ?? 0}`);
  }

  lines.push(
    '# HELP fet_solve_duration_seconds_sum Total time spent executing fet-cl in seconds',
    '# TYPE fet_solve_duration_seconds_sum counter',
    `fet_solve_duration_seconds_sum ${solveDurationSumSeconds.toFixed(3)}`,
    '# HELP fet_solve_duration_seconds_count Count of completed fet-cl runs',
    '# TYPE fet_solve_duration_seconds_count counter',
    `fet_solve_duration_seconds_count ${solveDurationCount}`,
    '# HELP fet_soft_conflict_weight Soft conflict weight from the most recent completed solve',
    '# TYPE fet_soft_conflict_weight gauge',
    `fet_soft_conflict_weight ${lastSoftConflictWeight}`,
    '# HELP process_resident_memory_bytes Process resident set size in bytes',
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${process.memoryUsage().rss}`
  );

  if (queueCounts) {
    lines.push(
      '# HELP fet_queue_depth Current BullMQ queue counts by state',
      '# TYPE fet_queue_depth gauge'
    );
    for (const state of ['waiting', 'active', 'completed', 'failed'] as const) {
      lines.push(`fet_queue_depth{state="${state}"} ${queueCounts[state] ?? 0}`);
    }
  }

  return lines.join('\n') + '\n';
}
