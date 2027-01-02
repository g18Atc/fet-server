import * as fs from 'fs/promises';
import * as path from 'path';
import type { ImportedFetDocument } from '../xml/fetImporter';
import { parseHighestStageSnapshot, type HighestStageRecovery } from './highestStageParser';

export type RecoveryChoice = 'current' | 'highest';
export interface RecoverySnapshot extends HighestStageRecovery {
  source: string;
  choice: RecoveryChoice;
}

/** Only accept solver output artifacts, never the original input file. */
export async function recoverAvailableSnapshots(
  directory: string, input: ImportedFetDocument | null
): Promise<Partial<Record<RecoveryChoice, RecoverySnapshot>>> {
  const result: Partial<Record<RecoveryChoice, RecoverySnapshot>> = {};
  const pending = [directory];
  while (pending.length) {
    const dir = pending.pop()!;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { pending.push(file); continue; }
      if (!entry.isFile()) continue;
      const name = entry.name.toLowerCase();
      const choice: RecoveryChoice | null = name.includes('highest_stage') && name.endsWith('.xml')
        ? 'highest' : name.endsWith('_activities.xml') ? 'current' : null;
      if (!choice) continue;
      try {
        const xml = await fs.readFile(file, 'utf8');
        const recovery = parseHighestStageSnapshot(xml, input);
        if (!input || recovery.placedActivities === 0) continue;
        if (!result[choice] || recovery.placedActivities > result[choice]!.placedActivities) {
          result[choice] = { ...recovery, source: path.basename(file), choice };
        }
      } catch { /* An incomplete artifact is not recoverable. */ }
    }
  }
  return result;
}
