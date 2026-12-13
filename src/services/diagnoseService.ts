import {
  DiagnosticsResult,
  DiagnosticsSnapshot,
  DiagnosticIssue,
  runProjectDiagnostics,
  SnapshotConstraint,
} from './diagnosticsService';

export interface ConstraintConflictCandidate {
  id: string | null;
  constraintType: string;
  category: string;
  weightPercentage: number;
  scopeType: 'teacher' | 'students' | 'room' | 'subject' | 'activity' | 'global';
  target: string;
  relaxationPriority: number;
  reason: string;
  suggestion: string;
}

export interface ConflictCluster {
  clusterKey: string;
  scopeType: string;
  target: string;
  constraintCount: number;
  issueCount: number;
  summary: string;
}

export interface DiagnosisReport {
  projectId: string;
  feasibleEstimate: boolean;
  diagnosticsSummary: DiagnosticsResult['summary'];
  hardBlockers: DiagnosticIssue[];
  warnings: DiagnosticIssue[];
  bottleneckActivityIds: number[];
  conflictClusters: ConflictCluster[];
  relaxationCandidates: ConstraintConflictCandidate[];
  remediationSteps: string[];
}

function asPayloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resolveConstraintTarget(constraint: SnapshotConstraint): {
  scopeType: ConstraintConflictCandidate['scopeType'];
  target: string;
} {
  const payload = asPayloadRecord(constraint.payload);
  const teacher = payload.Teacher_Name ?? payload.Teacher;
  if (typeof teacher === 'string' && teacher.length > 0) {
    return { scopeType: 'teacher', target: teacher };
  }
  if (typeof payload.Students === 'string' && payload.Students.length > 0) {
    return { scopeType: 'students', target: payload.Students };
  }
  if (typeof payload.Room === 'string' && payload.Room.length > 0) {
    return { scopeType: 'room', target: payload.Room };
  }
  if (typeof payload.Subject === 'string' && payload.Subject.length > 0) {
    return { scopeType: 'subject', target: payload.Subject };
  }
  if (payload.Activity_Id !== undefined) {
    const label = Array.isArray(payload.Activity_Id)
      ? payload.Activity_Id.join(',')
      : String(payload.Activity_Id);
    return { scopeType: 'activity', target: label };
  }
  return { scopeType: 'global', target: 'Global' };
}

function matchesUnplacedActivity(
  constraint: SnapshotConstraint,
  unplacedSet: Set<number>
): boolean {
  if (unplacedSet.size === 0) return false;
  const payload = asPayloadRecord(constraint.payload);
  const raw = payload.Activity_Id;
  if (typeof raw === 'number') return unplacedSet.has(raw);
  if (Array.isArray(raw)) {
    return raw.some((id) => typeof id === 'number' && unplacedSet.has(id));
  }
  return false;
}

function isNonCompulsoryConstraint(c: SnapshotConstraint): boolean {
  return (
    c.active &&
    c.constraintType !== 'ConstraintBasicCompulsoryTime' &&
    c.constraintType !== 'ConstraintBasicCompulsorySpace'
  );
}

function scoreRelaxationCandidate(
  constraint: SnapshotConstraint & { id?: string },
  overloadedTeachers: Set<string>,
  overloadedStudents: Set<string>,
  unplacedSet: Set<number>
): ConstraintConflictCandidate | null {
  if (!isNonCompulsoryConstraint(constraint)) return null;

  const { scopeType, target } = resolveConstraintTarget(constraint);
  const reasons: string[] = [];
  let priority = constraint.weightPercentage < 100 ? 60 : 25;

  if (scopeType === 'teacher' && overloadedTeachers.has(target)) {
    priority += 30;
    reasons.push(`Teacher "${target}" exceeds effective weekly availability`);
  }
  if (scopeType === 'students' && overloadedStudents.has(target)) {
    priority += 30;
    reasons.push(`Student set "${target}" exceeds effective weekly capacity`);
  }
  if (matchesUnplacedActivity(constraint, unplacedSet)) {
    priority += 35;
    reasons.push('Directly constrains an unplaced bottleneck activity');
  }
  if (constraint.weightPercentage < 100) {
    reasons.push(`Soft constraint (${constraint.weightPercentage}%) can be relaxed safely`);
  }
  if (reasons.length === 0) {
    if (
      constraint.constraintType.includes('MaxGaps') ||
      constraint.constraintType.includes('NotAvailable')
    ) {
      priority += 15;
      reasons.push('Tight availability or gap limit reduces placement flexibility');
    } else {
      return null;
    }
  }

  const suggestion =
    constraint.weightPercentage < 100
      ? `Temporarily disable or lower weight of ${constraint.constraintType} (${target})`
      : `Review ${constraint.constraintType} (${target}) or reduce weight below 100%`;

  return {
    id: constraint.id ?? null,
    constraintType: constraint.constraintType,
    category: constraint.category,
    weightPercentage: constraint.weightPercentage,
    scopeType,
    target,
    relaxationPriority: Math.min(100, priority),
    reason: reasons.join('; '),
    suggestion,
  };
}

function buildConflictClusters(
  constraints: SnapshotConstraint[],
  issues: DiagnosticIssue[]
): ConflictCluster[] {
  const clusterMap = new Map<string, ConflictCluster>();
  const touchCluster = (scopeType: string, target: string) => {
    const key = `${scopeType}:${target}`;
    let entry = clusterMap.get(key);
    if (!entry) {
      entry = {
        clusterKey: key,
        scopeType,
        target,
        constraintCount: 0,
        issueCount: 0,
        summary: '',
      };
      clusterMap.set(key, entry);
    }
    return entry;
  };

  for (const c of constraints) {
    if (!isNonCompulsoryConstraint(c)) continue;
    const { scopeType, target } = resolveConstraintTarget(c);
    touchCluster(scopeType, target).constraintCount += 1;
  }

  for (const issue of issues) {
    if (!issue.entityType || !issue.entityName) continue;
    const scope = issue.entityType === 'student' ? 'students' : issue.entityType;
    touchCluster(scope, issue.entityName).issueCount += 1;
  }

  return Array.from(clusterMap.values())
    .filter((c) => c.issueCount > 0 || c.constraintCount >= 3)
    .map((c) => ({
      ...c,
      summary: `${c.constraintCount} active constraint(s), ${c.issueCount} diagnostic issue(s) on ${c.scopeType} "${c.target}"`,
    }))
    .sort(
      (a, b) =>
        b.issueCount - a.issueCount ||
        b.constraintCount - a.constraintCount ||
        a.clusterKey.localeCompare(b.clusterKey)
    )
    .slice(0, 15);
}

export function diagnoseProjectInfeasibility(
  snap: DiagnosticsSnapshot,
  options?: { unplacedActivityIds?: number[] }
): DiagnosisReport {
  const diagnostics = runProjectDiagnostics(snap);
  const allIssues = [...diagnostics.errors, ...diagnostics.warnings];

  const overloadedTeachers = new Set<string>(
    diagnostics.teachers
      .filter((t) => t.effectiveAvailableSlots > 0 && t.assignedHours > t.effectiveAvailableSlots)
      .map((t) => t.name)
  );
  const overloadedStudents = new Set<string>(
    diagnostics.students
      .filter((s) => s.effectiveAvailableSlots > 0 && s.assignedHours > s.effectiveAvailableSlots)
      .map((s) => s.name)
  );
  const unplacedSet = new Set(options?.unplacedActivityIds ?? []);

  const candidates: ConstraintConflictCandidate[] = [];
  for (const c of snap.constraints) {
    const scored = scoreRelaxationCandidate(
      c as SnapshotConstraint & { id?: string },
      overloadedTeachers,
      overloadedStudents,
      unplacedSet
    );
    if (scored) candidates.push(scored);
  }
  candidates.sort(
    (a, b) =>
      b.relaxationPriority - a.relaxationPriority ||
      a.constraintType.localeCompare(b.constraintType) ||
      a.target.localeCompare(b.target)
  );

  const conflictClusters = buildConflictClusters(snap.constraints, allIssues);
  const remediationSteps: string[] = [];

  for (const blocker of diagnostics.errors.slice(0, 5)) {
    remediationSteps.push(`[Hard Blocker] ${blocker.message}`);
  }
  for (const cand of candidates.slice(0, 5)) {
    remediationSteps.push(`[Candidate] ${cand.suggestion} — ${cand.reason}`);
  }
  if (remediationSteps.length === 0) {
    remediationSteps.push(
      'No obvious structural infeasibility detected; try increasing timeLimitSeconds or testing additional random seeds.'
    );
  }

  return {
    projectId: snap.project.id,
    feasibleEstimate: diagnostics.ready && unplacedSet.size === 0,
    diagnosticsSummary: diagnostics.summary,
    hardBlockers: diagnostics.errors,
    warnings: diagnostics.warnings,
    bottleneckActivityIds: Array.from(unplacedSet).sort((a, b) => a - b),
    conflictClusters,
    relaxationCandidates: candidates.slice(0, 20),
    remediationSteps,
  };
}
