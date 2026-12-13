import type { RandomSeedConfig } from '../worker/fetWorker';

export type SolverEngineName = 'fet-cl';

export interface SolverRunRequest {
  jobId: string;
  projectId?: string;
  rawXml: string;
  timeLimitSeconds: number;
  randomSeed?: RandomSeedConfig;
}

export interface SolverRunOutcome {
  engine: SolverEngineName;
  status: 'DONE' | 'TIMEOUT' | 'FAILED' | 'CANCELLED';
  scheduledCount: number;
  softConflictWeight: number;
  logs: string;
}

export interface SolverAdapter {
  readonly name: SolverEngineName;
  describeCapabilities(): {
    name: SolverEngineName;
    supportsTimeLimit: boolean;
    supportsRandomSeed: boolean;
    supportsStreamingProgress: boolean;
  };
}

export class FetCliSolverAdapter implements SolverAdapter {
  readonly name: SolverEngineName = 'fet-cl';

  describeCapabilities() {
    return {
      name: this.name,
      supportsTimeLimit: true,
      supportsRandomSeed: true,
      supportsStreamingProgress: true,
    };
  }
}

const ADAPTER_REGISTRY: Record<SolverEngineName, SolverAdapter> = {
  'fet-cl': new FetCliSolverAdapter(),
};

export function getSolverAdapter(name: SolverEngineName = 'fet-cl'): SolverAdapter {
  return ADAPTER_REGISTRY[name];
}

export interface PolishRoomSpec {
  name: string;
  capacity: number;
  virtual?: boolean;
}

export interface PolishActivitySpec {
  fetActivityId: number;
  numberOfStudents?: number | null;
}

export interface PolishScheduleSlot {
  activityId: number;
  day: string;
  hour: string;
  room: string | null;
}

export interface RoomFitImprovement {
  activityId: number;
  day: string;
  hour: string;
  fromRoom: string;
  fromCapacity: number;
  toRoom: string;
  toCapacity: number;
  requiredStudents: number;
}

/**
 * Post-solve local-search polisher that tightens oversized room placements
 * to smaller free real rooms without breaking capacity or double-booking.
 */
export function polishScheduleRoomFit<T extends PolishScheduleSlot>(
  schedule: T[],
  rooms: PolishRoomSpec[],
  activities: PolishActivitySpec[]
): { schedule: T[]; improvements: RoomFitImprovement[] } {
  const realRooms = rooms
    .filter((r) => !r.virtual && r.capacity > 0)
    .slice()
    .sort((a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name));

  const roomByName = new Map(rooms.map((r) => [r.name, r]));
  const studentsByActivity = new Map(
    activities.map((a) => [a.fetActivityId, Math.max(0, Number(a.numberOfStudents ?? 0))])
  );

  const occupied = new Set<string>();
  for (const slot of schedule) {
    if (slot.room) {
      occupied.add(`${slot.day}|${slot.hour}|${slot.room}`);
    }
  }

  const improvements: RoomFitImprovement[] = [];
  const polished = schedule.map((slot) => {
    if (!slot.room) return { ...slot };
    const currentRoom = roomByName.get(slot.room);
    if (!currentRoom || currentRoom.virtual) return { ...slot };

    const requiredStudents = studentsByActivity.get(slot.activityId) ?? 0;
    const candidate = realRooms.find(
      (r) =>
        r.capacity >= requiredStudents &&
        r.capacity < currentRoom.capacity &&
        !occupied.has(`${slot.day}|${slot.hour}|${r.name}`)
    );

    if (!candidate) return { ...slot };

    occupied.delete(`${slot.day}|${slot.hour}|${slot.room}`);
    occupied.add(`${slot.day}|${slot.hour}|${candidate.name}`);
    improvements.push({
      activityId: slot.activityId,
      day: slot.day,
      hour: slot.hour,
      fromRoom: slot.room,
      fromCapacity: currentRoom.capacity,
      toRoom: candidate.name,
      toCapacity: candidate.capacity,
      requiredStudents,
    });

    return { ...slot, room: candidate.name };
  });

  return { schedule: polished, improvements };
}
