'use strict';

exports.up = (pgm) => {
  pgm.addColumns(
    'timetable_jobs',
    {
      is_active: { type: 'boolean', notNull: true, default: false },
      promoted_at: { type: 'timestamptz' },
    },
    { ifNotExists: true }
  );

  pgm.createIndex('timetable_jobs', ['project_id'], {
    name: 'idx_timetable_jobs_active_project',
    unique: true,
    where: 'is_active = TRUE AND project_id IS NOT NULL',
    ifNotExists: true,
  });
};

exports.down = (pgm) => {
  pgm.dropIndex('timetable_jobs', ['project_id'], {
    name: 'idx_timetable_jobs_active_project',
    ifExists: true,
  });
  pgm.dropColumns('timetable_jobs', ['promoted_at', 'is_active'], { ifExists: true });
};
