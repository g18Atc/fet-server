import 'dotenv/config';
import * as fs from 'fs/promises';
import * as path from 'path';
import { initDb, pool } from '../config/db';
import { ingestFetXmlToDb, ingestPayloadJsonToDb } from '../services/projectService';
import { TimetablePayloadSchema } from '../xml/schema';

interface SeedTarget {
  slug: string;
  name?: string;
  source: string;
  kind: 'json' | 'xml';
  filePath: string;
}

const SEED_TARGETS: SeedTarget[] = [
  {
    slug: 'small-quick-test',
    source: 'seed-json',
    kind: 'json',
    filePath: 'examples/small-quick-test.json',
  },
  {
    slug: 'university-timetable',
    source: 'seed-json',
    kind: 'json',
    filePath: 'examples/university-timetable.json',
  },
  {
    slug: 'full-university-ingestion',
    source: 'seed-master-json',
    kind: 'json',
    filePath: 'examples/full-university-ingestion.json',
  },
  {
    slug: 'official-anna-university',
    name: 'Official FET — Anna University Chennai (Chemical Engineering)',
    source: 'official-fet-7.14.0',
    kind: 'xml',
    filePath: 'examples/official-fet/anna-university-chennai.fet',
  },
  {
    slug: 'official-batna-university',
    name: 'Official FET — Batna University (Mechanical Dept)',
    source: 'official-fet-7.14.0',
    kind: 'xml',
    filePath: 'examples/official-fet/batna-university-mechanical.fet',
  },
  {
    slug: 'official-german-virtual-rooms',
    name: 'Official FET — German Secondary School (Virtual Rooms)',
    source: 'official-fet-7.14.0',
    kind: 'xml',
    filePath: 'examples/official-fet/german-secondary-virtual-rooms.fet',
  },
  {
    slug: 'official-sharif-university',
    name: 'Official FET — Sharif University',
    source: 'official-fet-7.14.0',
    kind: 'xml',
    filePath: 'examples/official-fet/sharif-university.fet',
  },
  {
    slug: 'official-argentina-isj',
    name: 'Official FET — Instituto San Jose (Argentina)',
    source: 'official-fet-7.14.0',
    kind: 'xml',
    filePath: 'examples/official-fet/argentina-horario-isj.fet',
  },
];

async function runSeed() {
  console.log('Initializing Neon PostgreSQL schema...');
  await initDb();

  for (const target of SEED_TARGETS) {
    const absPath = path.resolve(process.cwd(), target.filePath);
    const content = await fs.readFile(absPath, 'utf8');

    if (target.kind === 'json') {
      const parsed = TimetablePayloadSchema.parse(JSON.parse(content));
      const res = await ingestPayloadJsonToDb({
        payload: parsed,
        slug: target.slug,
        source: target.source,
        overwriteBySlug: true,
      });
      console.log(
        `[OK] ${res.slug} (${res.projectId}) — ${res.stats.activitiesCount} activities, ${res.stats.roomsCount} rooms, ${res.constraintSummary.totalTimeConstraints} time / ${res.constraintSummary.totalSpaceConstraints} space constraints`
      );
    } else {
      const res = await ingestFetXmlToDb({
        fetXml: content,
        slug: target.slug,
        name: target.name,
        source: target.source,
        overwriteBySlug: true,
      });
      console.log(
        `[OK] ${res.slug} (${res.projectId}) — ${res.stats.activitiesCount} activities, ${res.stats.roomsCount} rooms, ${res.constraintSummary.totalTimeConstraints} time / ${res.constraintSummary.totalSpaceConstraints} space constraints`
      );
    }
  }

  const tables = [
    'projects',
    'project_days',
    'project_hours',
    'buildings',
    'rooms',
    'subjects',
    'activity_tags',
    'teachers',
    'student_sets',
    'activities',
    'constraints',
    'timetable_jobs',
    'timetable_allocations',
  ];

  console.log('\n=== Neon PostgreSQL Row Counts ===');
  for (const tbl of tables) {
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
