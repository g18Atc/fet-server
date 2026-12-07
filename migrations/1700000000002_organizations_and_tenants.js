'use strict';

const ALLOWED_ORG_ROLES = ['ADMIN', 'SCHEDULER', 'VIEWER'];

exports.up = (pgm) => {
  pgm.createTable(
    'organizations',
    {
      id: { type: 'uuid', primaryKey: true },
      name: { type: 'text', notNull: true },
      slug: { type: 'text', notNull: true, unique: true },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
      updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
    },
    { ifNotExists: true }
  );

  pgm.createTable(
    'organization_members',
    {
      id: { type: 'uuid', primaryKey: true },
      organization_id: {
        type: 'uuid',
        notNull: true,
        references: '"organizations"',
        onDelete: 'CASCADE',
      },
      user_id: {
        type: 'uuid',
        notNull: true,
        references: '"users"',
        onDelete: 'CASCADE',
      },
      role: {
        type: 'text',
        notNull: true,
        default: 'VIEWER',
        check: `role IN (${ALLOWED_ORG_ROLES.map((r) => `'${r}'`).join(', ')})`,
      },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
    },
    {
      ifNotExists: true,
      constraints: {
        unique: ['organization_id', 'user_id'],
      },
    }
  );

  pgm.addColumns(
    'projects',
    {
      organization_id: {
        type: 'uuid',
        references: '"organizations"',
        onDelete: 'SET NULL',
      },
    },
    { ifNotExists: true }
  );

  pgm.createIndex('projects', 'organization_id', {
    name: 'idx_projects_organization_id',
    ifNotExists: true,
  });
  pgm.createIndex('organization_members', 'user_id', {
    name: 'idx_org_members_user_id',
    ifNotExists: true,
  });
  pgm.createIndex('organization_members', 'organization_id', {
    name: 'idx_org_members_org_id',
    ifNotExists: true,
  });
};

exports.down = (pgm) => {
  pgm.dropColumns('projects', ['organization_id'], { ifExists: true });
  pgm.dropTable('organization_members', { ifExists: true });
  pgm.dropTable('organizations', { ifExists: true });
};
