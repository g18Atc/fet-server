import 'dotenv/config';
import * as fs from 'fs/promises';
import * as path from 'path';
import { initDb, pool } from '../config/db';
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
  console.log('Initializing Neon PostgreSQL schema...');
  await initDb();

  for (const target of SEED_TARGETS) {
    const res = await ingestSeedTarget(target);
    console.log(
      `[OK] ${res.slug} (${res.projectId}) — ${res.stats.activitiesCount} activities, ${res.stats.roomsCount} rooms, ${res.constraintSummary.totalTimeConstraints} time / ${res.constraintSummary.totalSpaceConstraints} space constraints`
    );
  }

  console.log('\n=== Neon PostgreSQL Row Counts ===');
  for (const tbl of NEON_TABLES) {
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
    console.log(`  ${tbl.padEnd(24)} ${rows[0].cnt}`);
  }
}

runSeed()
  .then(async () => {
    await pool.end();
    console.log('\nNEON_SEED_COMPLETE');
  })
  .catch(async (err) => {
    console.error('NEON_SEED_FAILED:', err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
