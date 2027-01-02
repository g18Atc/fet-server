import type { ImportedFetDocument } from '../xml/fetImporter';
import type { ScheduledSlot } from '../xml/fetParser';

export function validatePlacements(slots: ScheduledSlot[], input: ImportedFetDocument | null) {
  if (!input) throw new Error('Cannot validate placements without input metadata');
  const active = new Set(input.activities.filter(a => a.active !== false).map(a => a.id));
  const days = new Set(input.days.map(d => d.name));
  const hours = new Set(input.hours.map(h => h.name));
  const seen = new Set<number>();
  const valid: ScheduledSlot[] = [];
  const invalid: number[] = [];
  for (const slot of slots) {
    if (!active.has(slot.activityId) || seen.has(slot.activityId) ||
        !slot.day.trim() || !slot.hour.trim() || !days.has(slot.day) || !hours.has(slot.hour)) {
      invalid.push(slot.activityId);
      continue;
    }
    seen.add(slot.activityId);
    valid.push(slot);
  }
  return { valid, invalid, unplaced: [...active].filter(id => !seen.has(id)).sort((a,b) => a-b),
    total: active.size, complete: seen.size === active.size && invalid.length === 0 };
}
