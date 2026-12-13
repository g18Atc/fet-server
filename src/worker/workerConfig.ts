import * as os from 'os';

export function resolveWorkerConcurrency(raw = process.env.WORKER_CONCURRENCY): number {
  const maxCpus = Math.max(1, os.cpus().length);
  if (!raw || raw.trim() === '') return 1;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, maxCpus);
}
