import 'dotenv/config';
import * as fs from 'fs/promises';
import * as path from 'path';
import { initDb, pool } from '../config/db';
import { logError, logInfo } from '../config/logger';
import { ingestFetXmlToDb, ingestPayloadJsonToDb } from '../services/projectService';
import { TimetablePayloadSchema } from '../xml/schema';

type SeedTuple = readonly [
  slug: string,
  kind: 'json' | 'xml',
  filePath: string,
  source: string,
  name?: string,
];

const OFFICIAL_SOURCE = 'official-fet-7.14.0';

const SEED_TARGETS: readonly SeedTuple[] = [
  ['small-quick-test', 'json', 'examples/small-quick-test.json', 'seed-json'],
  ['university-timetable', 'json', 'examples/university-timetable.json', 'seed-json'],
  ['full-university-ingestion', 'json', 'examples/full-university-ingestion.json', 'seed-master-json'],
  ['official-anna-university', 'xml', 'examples/official-fet/anna-university-chennai.fet', OFFICIAL_SOURCE, 'Official FET — Anna University Chennai (Chemical Engineering)'],
  ['official-batna-university', 'xml', 'examples/official-fet/batna-university-mechanical.fet', OFFICIAL_SOURCE, 'Official FET — Batna University (Mechanical Dept)'],
  ['official-german-virtual-rooms', 'xml', 'examples/official-fet/german-secondary-virtual-rooms.fet', OFFICIAL_SOURCE, 'Official FET — German Secondary School (Virtual Rooms)'],
  ['official-sharif-university', 'xml', 'examples/official-fet/sharif-university.fet', OFFICIAL_SOURCE, 'Official FET — Sharif University'],
  ['official-argentina-isj', 'xml', 'examples/official-fet/argentina-horario-isj.fet', OFFICIAL_SOURCE, 'Official FET — Instituto San Jose (Argentina)'],
];

const NEON_TABLES =
  'projects project_days project_hours buildings rooms subjects activity_tags teachers student_sets activities constraints timetable_jobs timetable_allocations'.split(
    ' '
  );

async function ingestSeedTarget([slug, kind, filePath, source, name]: SeedTuple) {
  const content = await fs.readFile(path.resolve(process.cwd(), filePath), 'utf8');
  return kind === 'json'
    ? ingestPayloadJsonToDb({
        payload: TimetablePayloadSchema.parse(JSON.parse(content)),
        slug,
        source,
        overwriteBySlug: true,
      })
    : ingestFetXmlToDb({
        fetXml: content,
        slug,
        name,
        source,
        overwriteBySlug: true,
      });
}

async function runSeed() {
  logInfo('neon_seed_initializing_schema');
  await initDb();

  for (const target of SEED_TARGETS) {
    const res = await ingestSeedTarget(target);
    logInfo('neon_seed_target_complete', {
      slug: res.slug,
      projectId: res.projectId,
      activitiesCount: res.stats.activitiesCount,
      roomsCount: res.stats.roomsCount,
      totalTimeConstraints: res.constraintSummary.totalTimeConstraints,
      totalSpaceConstraints: res.constraintSummary.totalSpaceConstraints,
    });
  }

  const counts: Record<string, number> = {};
  for (const tbl of NEON_TABLES) {
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
    counts[tbl] = rows[0].cnt;
  }
  logInfo('neon_seed_row_counts', { counts });
}

runSeed()
  .then(async () => {
    await pool.end();
    logInfo('neon_seed_complete');
  })
  .catch(async (err) => {
    logError('neon_seed_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    await pool.end().catch(() => {});
    process.exit(1);
  });
