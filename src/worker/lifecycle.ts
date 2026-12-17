export async function drainWorker(
  worker: { close(): Promise<void> },
  queue: { close(): Promise<void> },
  redis: { quit(): Promise<unknown> },
  pool: { end(): Promise<void> }
): Promise<void> {
  // BullMQ must finish persisting results before either connection is closed.
  await worker.close();
  await queue.close();
  await Promise.all([redis.quit(), pool.end()]);
}
