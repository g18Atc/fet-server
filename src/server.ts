import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { fetQueue, startFetWorker } from './worker/fetWorker';
import { FetInputSchema } from './xml/schema';

const app = express();
app.use(express.json({ limit: '2mb' }));

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

app.post('/api/timetables', async (req: Request, res: Response) => {
  const parsed = FetInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid FET input payload', details: parsed.error.flatten() });
    return;
  }

  const job = await fetQueue.add('generate-timetable', { input: parsed.data });
  res.status(202).json({ jobId: job.id });
});

const worker = startFetWorker();
const port = Number(process.env.PORT ?? 3000);

const server = app.listen(port, () => {
  console.log(`fet-api listening on port ${port}`);
});

async function shutdown(): Promise<void> {
  await worker.close();
  await fetQueue.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
