import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

const { query } = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock('../../src/config/db', () => ({
  pool: {
    query,
    connect: vi.fn(),
  },
}));

vi.mock('../../src/config/redis', () => ({
  isRedisReady: () => false,
  redis: {},
  withTimeout: (promise: Promise<unknown>) => promise,
}));

vi.mock('../../src/worker/fetWorker', () => ({
  fetQueue: {
    add: vi.fn(),
  },
}));

import {
  mapActivityRow,
  mapActivityTagRow,
  mapConstraintRow,
  mapNamedCodeRow,
  mapProjectRow,
  mapRoomRow,
  mapStudentRow,
  mapTeacherRow,
} from '../../src/services/projectService';
import { projectsRouter } from '../../src/routes/projects';

const projectId = '10000000-0000-4000-8000-000000000001';

type OpenApiSchema = {
  $ref?: string;
  allOf?: OpenApiSchema[];
  properties?: Record<string, OpenApiSchema>;
  required?: string[];
  type?: string;
};

type OpenApiDocument = {
  paths: Record<
    string,
    {
      get: {
        responses: Record<
          string,
          { content: Record<string, { schema: OpenApiSchema }> }
        >;
      };
    }
  >;
  components: { schemas: Record<string, OpenApiSchema> };
};

function loadOpenApiDocument(): OpenApiDocument {
  return parse(
    readFileSync(resolve(process.cwd(), 'docs/openapi.yml'), 'utf8')
  ) as OpenApiDocument;
}

function resolveSchema(
  schema: OpenApiSchema,
  components: Record<string, OpenApiSchema>
): OpenApiSchema {
  if (schema.$ref) {
    const name = schema.$ref.split('/').pop();
    if (!name || !components[name]) throw new Error(`Unknown schema ref ${schema.$ref}`);
    return resolveSchema(components[name], components);
  }

  return (schema.allOf ?? []).reduce<OpenApiSchema>(
    (result, child) => {
      const resolved = resolveSchema(child, components);
      return {
        properties: { ...result.properties, ...resolved.properties },
        required: [...new Set([...(result.required ?? []), ...(resolved.required ?? [])])],
      };
    },
    { ...schema, allOf: undefined }
  );
}

function expectRequiredContractFields(
  value: Record<string, unknown>,
  schema: OpenApiSchema,
  components: Record<string, OpenApiSchema>
) {
  const resolved = resolveSchema(schema, components);
  for (const field of resolved.required ?? []) {
    expect(value, `OpenAPI required field "${field}"`).toHaveProperty(field);
  }
  for (const [field, childSchema] of Object.entries(resolved.properties ?? {})) {
    const childValue = value[field];
    if (
      childValue !== null &&
      typeof childValue === 'object' &&
      !Array.isArray(childValue)
    ) {
      expectRequiredContractFields(
        childValue as Record<string, unknown>,
        childSchema,
        components
      );
    }
  }
}

describe('backend DTO contracts', () => {
  beforeEach(() => {
    query.mockReset();
  });

  it('maps database entity rows to camelCase DTOs with unified identifiers', () => {
    const row = {
      id: 'entity-id',
      project_id: projectId,
      name: 'Math',
      long_name: 'Mathematics',
      code: 'MAT',
      comments: '',
    };
    const mapped = mapNamedCodeRow(row);
    const project = mapProjectRow({
      id: projectId,
      slug: 'test-project',
      name: 'Test Project',
      mode: 'Official',
      fet_version: '7.14.0',
      comments: '',
      source: 'test',
      created_at: new Date(0),
      updated_at: new Date(0),
    });

    expect(mapped).toMatchObject({
      id: 'entity-id',
      projectId,
      name: 'Math',
      longName: 'Mathematics',
    });
    expect(mapped).not.toHaveProperty('project_id');

    const otherDtos = [
      mapRoomRow({ ...row, building_id: null, building_name: '', capacity: 20, is_virtual: false, sets_of_real_rooms: [] }),
      mapActivityTagRow({ ...row, printable: true }),
      mapTeacherRow({ ...row, target_number_of_hours: 5, qualified_subjects: [] }),
      mapStudentRow({ ...row, parent_id: null, level: 'YEAR', number_of_students: 20 }),
      mapActivityRow({
        ...row,
        fet_activity_id: 1,
        activity_group_id: 0,
        subject_name: 'Math',
        teachers: ['A'],
        students: ['Year 1'],
        activity_tags: [],
        duration: 1,
        total_duration: 1,
        number_of_students: 20,
        active: true,
      }),
      mapConstraintRow({
        ...row,
        category: 'TIME',
        constraint_type: 'ConstraintBasicCompulsoryTime',
        weight_percentage: 100,
        active: true,
        payload: {},
        created_at: new Date(0),
      }),
    ];

    const dtos = [
      [mapped, 'NamedCodeEntityDTO'],
      [otherDtos[0], 'RoomDTO'],
      [otherDtos[1], 'ActivityTagDTO'],
      [otherDtos[2], 'TeacherDTO'],
      [otherDtos[3], 'StudentSetDTO'],
      [otherDtos[4], 'ActivityDTO'],
      [otherDtos[5], 'ConstraintDTO'],
      [project, 'ProjectDTO'],
    ] as const;
    const components = loadOpenApiDocument().components.schemas;

    for (const [dto, schemaName] of dtos) {
      expect(dto).toHaveProperty('id');
      if (schemaName !== 'ProjectDTO') {
        expect(dto).toHaveProperty('projectId', projectId);
      }
      expect(Object.keys(dto).some((key) => key.includes('_'))).toBe(false);
      expectRequiredContractFields(
        dto,
        { $ref: `#/components/schemas/${schemaName}` },
        components
      );
    }

    expect(project).toHaveProperty('id', projectId);
    expect(project).toHaveProperty('fetVersion', '7.14.0');
    expect(project).not.toHaveProperty('project_id');
  });

  it('serves project details with the required OpenAPI DTO fields', async () => {
    const app = express();
    app.use(projectsRouter);
    query.mockResolvedValue({
      rows: [
        {
          id: projectId,
          slug: 'test-project',
          name: 'Test Project',
          mode: 'Official',
          fet_version: '7.14.0',
          comments: '',
          source: 'test',
          created_at: new Date(0).toISOString(),
          updated_at: new Date(0).toISOString(),
          days_count: 5,
          hours_count: 6,
          buildings_count: 1,
          rooms_count: 4,
          virtual_rooms_count: 1,
          subjects_count: 3,
          activity_tags_count: 2,
          teachers_count: 8,
          student_sets_count: 5,
          activities_count: 25,
          time_constraints_count: 4,
          space_constraints_count: 2,
        },
      ],
    });

    const response = await request(app).get(`/api/projects/${projectId}`).expect(200);
    const openapi = loadOpenApiDocument();
    const schema = openapi.paths['/api/projects/{projectId}'].get.responses['200']
      .content['application/json'].schema;

    expectRequiredContractFields(response.body, schema, openapi.components.schemas);
    expect(response.body).toHaveProperty('counts.activities', 25);
    expect(Object.keys(response.body).some((key: string) => key.includes('_'))).toBe(false);
    expect(query).toHaveBeenCalledOnce();
    expect(String(query.mock.calls[0][0])).toContain('COUNT(*)');
  });

});
