import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import { mapConstraintRow } from '../services/projectService';
import { validateConstraintPayload } from '../services/constraintCatalog';
import {
  asyncHandler,
  buildQueryFilters,
  parseBody,
  parseOptionalPagination,
  parseUuidParam,
  registerProjectDeleteRoute,
  requireProject,
  runPaginatedQuery,
} from './utils';

function rejectInvalidConstraintPayload(
  res: import('express').Response,
  constraintType: string,
  category: 'TIME' | 'SPACE',
  payload: Record<string, unknown>
): boolean {
  const payloadCheck = validateConstraintPayload(constraintType, category, payload);
  if (payloadCheck.ok) return false;
  res.status(400).json({
    error: payloadCheck.error,
    expectedFields: payloadCheck.expectedFields,
    details: payloadCheck.details,
  });
  return true;
}

export const constraintsRouter = Router();

const CreateConstraintSchema = z.object({
  category: z.enum(['TIME', 'SPACE']),
  constraintType: z.string().min(1).max(120),
  weightPercentage: z.number().min(0).max(100).default(100),
  active: z.boolean().default(true),
  payload: z.record(z.unknown()).default({}),
  comments: z.string().default(''),
});

const UpdateConstraintSchema = z.object({
  weightPercentage: z.number().min(0).max(100).optional(),
  active: z.boolean().optional(),
  payload: z.record(z.unknown()).optional(),
  comments: z.string().optional(),
});

constraintsRouter.get(
  '/api/projects/:projectId/constraints',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;

    let categoryFilter: string | undefined;
    if (req.query.category) {
      const cat = String(req.query.category).toUpperCase();
      if (cat !== 'TIME' && cat !== 'SPACE') {
        return res.status(400).json({ error: 'category must be TIME or SPACE' });
      }
      categoryFilter = cat;
    }

    const pagination = parseOptionalPagination(req, res);
    if (!pagination) return;

    const { whereSql: baseWhereSql, params: baseParams } = buildQueryFilters('project_id', project.id, [
      { column: 'category', value: categoryFilter },
      { column: 'constraint_type', value: req.query.type ? String(req.query.type) : undefined },
      {
        column: 'active',
        value: req.query.active === undefined ? undefined : String(req.query.active).toLowerCase() === 'true',
      },
    ]);

    const params = [...baseParams];
    let whereSql = baseWhereSql;
    if (pagination.search) {
      params.push(`%${pagination.search}%`);
      whereSql = `${baseWhereSql} AND (constraint_type ILIKE $${params.length} OR comments ILIKE $${params.length})`;
    }

    const { rows, total, paginationField } = await runPaginatedQuery({
      table: 'constraints',
      whereSql,
      params,
      orderBy: 'category ASC, constraint_type ASC, created_at ASC',
      pagination,
    });

    return res.json({
      projectId: project.id,
      count: total,
      ...paginationField,
      constraints: rows.map((c) => mapConstraintRow(c, true)),
    });
  })
);

constraintsRouter.post(
  '/api/projects/:projectId/constraints',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const body = parseBody(CreateConstraintSchema, req.body, res);
    if (!body) return;
    if (rejectInvalidConstraintPayload(res, body.constraintType, body.category, body.payload)) return;

    const { rows } = await pool.query(
      `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        randomUUID(),
        project.id,
        body.category,
        body.constraintType,
        body.weightPercentage,
        body.active,
        JSON.stringify(body.payload),
        body.comments,
      ]
    );

    return res.status(201).json(mapConstraintRow(rows[0], true));
  })
);

constraintsRouter.patch(
  '/api/projects/:projectId/constraints/:constraintId',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const constraintId = parseUuidParam(req.params.constraintId, 'constraintId', res);
    if (!constraintId) return;
    const body = parseBody(UpdateConstraintSchema, req.body, res);
    if (!body) return;

    if (body.payload !== undefined) {
      const existing = await pool.query<{ category: 'TIME' | 'SPACE'; constraint_type: string }>(
        `SELECT category, constraint_type FROM constraints WHERE id = $1 AND project_id = $2`,
        [constraintId, project.id]
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'Constraint not found' });
      if (
        rejectInvalidConstraintPayload(
          res,
          existing.rows[0].constraint_type,
          existing.rows[0].category,
          body.payload
        )
      ) {
        return;
      }
    }

    const { rows } = await pool.query(
      `UPDATE constraints
       SET weight_percentage = COALESCE($1, weight_percentage),
           active = COALESCE($2, active),
           payload = COALESCE($3, payload),
           comments = COALESCE($4, comments)
       WHERE id = $5 AND project_id = $6
       RETURNING *`,
      [
        body.weightPercentage ?? null,
        body.active ?? null,
        body.payload ? JSON.stringify(body.payload) : null,
        body.comments ?? null,
        constraintId,
        project.id,
      ]
    );

    if (rows.length === 0) return res.status(404).json({ error: 'Constraint not found' });
    return res.json(mapConstraintRow(rows[0], false));
  })
);

registerProjectDeleteRoute(constraintsRouter, {
  segment: 'constraints',
  table: 'constraints',
  idParam: 'constraintId',
  label: 'Constraint',
});
