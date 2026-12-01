import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Queue, Worker, type Job } from 'bullmq';
import { redis } from '../config/redis';
import { parseFetActivitiesXml, type ParsedActivity } from '../xml/fetParser';
import { serializeToFetXml } from '../xml/fetSerializer';
import type { FetInput } from '../xml/schema';

export const FET_QUEUE_NAME = 'fet-timetable';

export interface FetJobData {
  input: FetInput;
}

export interface FetJobResult {
  activities: ParsedActivity[];
}

export const fetQueue = new Queue<FetJobData, FetJobResult>(FET_QUEUE_NAME, {
  connection: redis,
});

function runFetCl(inputFilePath: string, outputDir: string): Promise<void> {
  const fetClPath = process.env.FET_CL_PATH ?? 'fet-cl';

  return new Promise((resolve, reject) => {
    const child = spawn(
      fetClPath,
      [`--inputfile=${inputFilePath}`, `--outputdir=${outputDir}`],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`fet-cl exited with code ${code}: ${stderr.trim()}`));
      }
    });
  });
}

async function findActivitiesXml(dir: string): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findActivitiesXml(fullPath);
      if (nested) return nested;
    } else if (entry.isFile() && entry.name.endsWith('_activities.xml')) {
      return fullPath;
    }
  }
  return null;
}

async function processFetJob(job: Job<FetJobData, FetJobResult>): Promise<FetJobResult> {
  const workDir = await mkdtemp(join(tmpdir(), `fet-${job.id ?? 'job'}-`));

  try {
    const inputPath = join(workDir, 'timetable.fet');
    const outputDir = join(workDir, 'out');
    const xml = serializeToFetXml(job.data.input);

    await writeFile(inputPath, xml, 'utf8');
    await runFetCl(inputPath, outputDir);

    const activitiesFile = await findActivitiesXml(outputDir);
    if (!activitiesFile) {
      throw new Error('fet-cl completed without generating a *_activities.xml file');
    }

    const activitiesXml = await readFile(activitiesFile, 'utf8');
    const activities = parseFetActivitiesXml(activitiesXml);

    return { activities };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export function startFetWorker(): Worker<FetJobData, FetJobResult> {
  return new Worker<FetJobData, FetJobResult>(FET_QUEUE_NAME, processFetJob, {
    connection: redis,
  });
}
