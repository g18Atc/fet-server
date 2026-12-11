'use strict';

exports.up = (pgm) => {
  pgm.createTable(
    'project_revisions',
    {
      id: { type: 'uuid', primaryKey: true },
      project_id: {
        type: 'uuid',
        notNull: true,
        references: '"projects"',
        onDelete: 'CASCADE',
      },
      revision_number: { type: 'integer', notNull: true },
      snapshot: { type: 'jsonb', notNull: true },
      reason: { type: 'text', notNull: true, default: 'manual' },
      created_by: {
        type: 'uuid',
        references: '"users"',
        onDelete: 'SET NULL',
      },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
    },
    { ifNotExists: true }
  );

  pgm.createIndex('project_revisions', 'project_id', {
    name: 'idx_project_revisions_project',
    ifNotExists: true,
  });
  pgm.createIndex(
    'project_revisions',
    ['project_id', 'revision_number'],
    {
      name: 'idx_project_revisions_project_rev',
      unique: true,
      ifNotExists: true,
    }
  );
  pgm.createIndex('project_revisions', 'created_at', {
    name: 'idx_project_revisions_created_at',
    ifNotExists: true,
  });
};

exports.down = (pgm) => {
  pgm.dropTable('project_revisions', { ifExists: true });
};
