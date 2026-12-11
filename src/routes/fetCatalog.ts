import { Router } from 'express';
import { FET_CONSTRAINT_CATALOG } from '../services/constraintCatalog';

export const fetCatalogRouter = Router();

fetCatalogRouter.get('/api/fet/catalog', (req, res) => {
  const modeFilter = typeof req.query.mode === 'string' ? req.query.mode : null;
  const filtered = modeFilter
    ? FET_CONSTRAINT_CATALOG.filter((c) => c.modes.includes(modeFilter as any))
    : FET_CONSTRAINT_CATALOG;

  res.json({
    engine: 'FET',
    targetVersion: '7.14.0',
    modes: ['Official', 'Mornings-Afternoons', 'Block-Planning', 'Terms'],
    limits: {
      maxDaysPerWeek: 1000,
      maxHoursPerDay: 1440,
      maxSubgroups: 30000,
      maxActivities: 500000,
      maxRooms: 30000,
      maxBuildings: 30000,
      weightRange: [0, 100],
    },
    studentHierarchyLevels: ['YEAR', 'GROUP', 'SUBGROUP'],
    csvEntities: {
      export: ['buildings', 'rooms', 'subjects', 'activity-tags', 'teachers', 'students', 'activities', 'timetable'],
      import: ['buildings', 'rooms', 'subjects', 'activity-tags', 'teachers', 'students', 'activities'],
    },
    views: ['teachers', 'students', 'rooms', 'days', 'conflicts'],
    constraintCount: filtered.length,
    constraints: {
      time: filtered.filter((c) => c.category === 'TIME'),
      space: filtered.filter((c) => c.category === 'SPACE'),
    },
  });
});
