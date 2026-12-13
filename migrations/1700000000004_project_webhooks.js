'use strict';

exports.up = (pgm) => {
  pgm.createTable(
    'project_webhooks',
    {
      id: { type: 'uuid', primaryKey: true },
      project_id: {
        type: 'uuid',
        notNull: true,
        references: '"projects"',
        onDelete: 'CASCADE',
      },
      url: { type: 'text', notNull: true },
      signing_key: { type: 'varchar(255)', notNull: true },
      events: {
        type: 'jsonb',
        notNull: true,
        default: pgm.func('\'["job.completed","job.failed"]\'::jsonb'),
      },
      active: { type: 'boolean', notNull: true, default: true },
      description: { type: 'text', notNull: true, default: '' },
      last_status_code: { type: 'integer' },
      last_triggered_at: { type: 'timestamptz' },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
      updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
    },
    { ifNotExists: true }
  );

  pgm.createIndex('project_webhooks', ['project_id', 'active'], {
    name: 'idx_project_webhooks_project',
    ifNotExists: true,
  });
};

exports.down = (pgm) => {
  pgm.dropTable('project_webhooks', { ifExists: true });
};
