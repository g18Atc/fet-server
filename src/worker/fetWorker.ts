import { Queue, Worker, Job } from 'bullmq';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { redis } from '../config/redis';
import { pool } from '../config/db';
import { parseActivitiesXml } from '../xml/fetParser';

export const FET_QUEUE_NAME = 'fet-generation-queue';

export const fetQueue = new Queue(FET_QUEUE_NAME, { connection: redis });

function runFetBinary(inputPath: string, outputDir: string, timeLimitSec = 45): Promise<string> {
  return new Promise((resolve, reject) => {
    const engineRoot = path.resolve(process.cwd(), 'fet-engine');
    const binaryPath = path.join(engineRoot, 'bin', 'fet-cl');
    const libPath = path.join(engineRoot, 'lib');

    const child = spawn(
      binaryPath,
      [
        `--inputfile=${inputPath}`,
        `--outputdir=${outputDir}`,
        `--timelimitseconds=${timeLimitSec}`,
      ],
      {
        env: {
          ...process.env,
          QT_QPA_PLATFORM: 'offscreen',
          LD_LIBRARY_PATH: `${libPath}:${process.env.LD_LIBRARY_PATH || ''}`,
        },
      }
    );

    let logs = '';
    child.stdout.on('data', (chunk) => (logs += chunk.toString()));
    child.stderr.on('data', (chunk) => (logs += chunk.toString()));

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve(logs);
      else reject(new Error(`fet-cl exited with code ${code}:\n${logs}`));
    });
  });
}

export function startFetWorker() {
  const worker = new Worker(
    FET_QUEUE_NAME,
    async (job: Job<{ jobId: string; rawXml: string }>) => {
      const { jobId, rawXml } = job.data;
      const workDir = path.join('/tmp', 'fet_jobs', jobId);
      const inputFile = path.join(workDir, 'input.fet');
      const outputDir = path.join(workDir, 'out');

      await pool.query(
        `UPDATE timetable_jobs SET status = 'RUNNING', updated_at = NOW() WHERE id = $1`,
        [jobId]
      );

      try {
        await fs.mkdir(outputDir, { recursive: true });
        await fs.writeFile(inputFile, rawXml, 'utf-8');

        const stdout = await runFetBinary(inputFile, outputDir, 45);

        // FET outputs to <outputDir>/timetables/input/input_activities.xml
        const activitiesXmlPath = path.join(
          outputDir,
          'timetables',
          'input',
          'input_activities.xml'
        );
        const activitiesXml = await fs.readFile(activitiesXmlPath, 'utf-8');
        const schedule = parseActivitiesXml(activitiesXml);

        const resultPayload = { schedule, rawActivitiesXml: activitiesXml, logs: stdout };

        await pool.query(
          `UPDATE timetable_jobs SET status = 'DONE', result = $1, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(resultPayload), jobId]
        );

        // Cache completed timetable in Redis for 24 hours
        await redis.set(`timetable:${jobId}`, JSON.stringify(resultPayload), 'EX', 86400);

        return resultPayload;
      } catch (err: any) {
        await pool.query(
          `UPDATE timetable_jobs SET status = 'FAILED', error = $1, updated_at = NOW() WHERE id = $2`,
          [err.message || 'Unknown solver error', jobId]
        );
        throw err;
      } finally {
        // Always clean up /tmp to protect Render's ephemeral disk
        await fs.rm(workDir, { recursive: true, force: true });
      }
    },
    {
      connection: redis,
      concurrency: 1, // Strict cap for Render Free 512MB RAM
    }
  );

  return worker;
}
