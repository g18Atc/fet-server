export function getOrphanedRunningJobIds(
  runningJobIds: string[],
  activeJobIds: string[]
): string[] {
  const active = new Set(activeJobIds);
  return runningJobIds.filter((jobId) => !active.has(jobId));
}

export async function reconcileOrphanedRunningJobs(
  query: (
    sql: string,
    params?: unknown[]
  ) => Promise<{ rows: Array<{ id: string }> }>,
  getActiveJobs: () => Promise<Array<{ id: string; data?: { jobId?: string } }>>
): Promise<number> {
  const [runningJobs, activeQueueJobs] = await Promise.all([
    query(`SELECT id FROM timetable_jobs WHERE status = 'RUNNING'`),
    getActiveJobs(),
  ]);
  const orphanedIds = getOrphanedRunningJobIds(
    runningJobs.rows.map((job) => job.id),
    activeQueueJobs.map((job) => String(job.data?.jobId ?? job.id))
  );

  if (orphanedIds.length === 0) return 0;

  await query(
    `UPDATE timetable_jobs
     SET status = 'FAILED',
         error = 'Worker restarted while job was running',
         updated_at = NOW()
     WHERE status = 'RUNNING' AND id = ANY($1::uuid[])`,
    [orphanedIds]
  );
  return orphanedIds.length;
}
