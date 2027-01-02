import { ChildProcess } from 'child_process';

export class FetJobCancelledError extends Error {
  constructor(jobId: string, public readonly recoveryChoice: 'current' | 'highest' = 'highest') {
    super(`FET job ${jobId} was cancelled`);
    this.name = 'FetJobCancelledError';
  }
}

interface ActiveFetProcess {
  terminate: (reason: Error) => void;
  closed: Promise<void>;
  reason?: Error;
}

const activeFetProcesses = new Map<string, ActiveFetProcess>();
const activeJobs = new Set<string>();
const pendingCancellations = new Map<string, Error>();
const cancellationWaiters = new Map<string, Array<(cancelled: boolean) => void>>();

function resolveCancellationWaiters(jobId: string, cancelled: boolean) {
  const waiters = cancellationWaiters.get(jobId);
  if (!waiters) return;
  cancellationWaiters.delete(jobId);
  for (const resolve of waiters) resolve(cancelled);
}

export function markFetJobActive(jobId: string) {
  activeJobs.add(jobId);
}

export function markFetJobFinished(jobId: string) {
  activeJobs.delete(jobId);
  pendingCancellations.delete(jobId);
  resolveCancellationWaiters(jobId, false);
}

export function trackActiveFetProcess(
  jobId: string,
  child: ChildProcess
): ActiveFetProcess {
  let settled = false;
  let terminationReason: Error | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  let resolveClosed: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const finish = () => {
    if (settled) return;
    settled = true;
    if (killTimer) clearTimeout(killTimer);
    if (activeFetProcesses.get(jobId)?.closed === closed) {
      activeFetProcesses.delete(jobId);
    }
    resolveClosed();
    resolveCancellationWaiters(
      jobId,
      terminationReason instanceof FetJobCancelledError
    );
  };
  const active: ActiveFetProcess = {
    closed,
    terminate(reason) {
      if (settled || terminationReason) return;
      terminationReason = reason;
      active.reason = reason;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (!settled) child.kill('SIGKILL');
      }, 2000);
    },
  };

  activeFetProcesses.set(jobId, active);
  child.once('close', finish);
  child.once('error', finish);
  const pendingCancellation = pendingCancellations.get(jobId);
  if (pendingCancellation) active.terminate(pendingCancellation);
  return active;
}

export async function cancelActiveFetProcess(jobId: string): Promise<boolean> {
  const active = activeFetProcesses.get(jobId);
  if (!active) {
    if (!activeJobs.has(jobId)) return false;
    const reason = new FetJobCancelledError(jobId);
    pendingCancellations.set(jobId, reason);
    return new Promise((resolve) => {
      const waiters = cancellationWaiters.get(jobId) ?? [];
      waiters.push(resolve);
      cancellationWaiters.set(jobId, waiters);
    });
  }

  active.terminate(new FetJobCancelledError(jobId));
  await active.closed;
  return active.reason instanceof FetJobCancelledError;
}
