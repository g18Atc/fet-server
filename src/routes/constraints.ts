import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import { resolveProject } from '../services/projectService';
import { JobIdParamSchema } from '../xml/schema';
import { asyncHandler } from './utils';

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
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const clauses: string[] = ['project_id = $1'];
    const params: unknown[] = [project.id];

    if (req.query.category) {
      const cat = String(req.query.category).toUpperCase();
      if (cat !== 'TIME' && cat !== 'SPACE') {
        return res.status(400).json({ error: 'category must be TIME or SPACE' });
      }
      params.push(cat);
      clauses.push(`category = $${params.length}`);
    }

    if (req.query.type) {
      params.push(String(req.query.type));
      clauses.push(`constraint_type = $${params.length}`);
    }

    if (req.query.active !== undefined) {
      params.push(String(req.query.active).toLowerCase() === 'true');
      clauses.push(`active = $${params.length}`);
    }

    const { rows } = await pool.query(
      `SELECT * FROM constraints WHERE ${clauses.join(' AND ')} ORDER BY category ASC, constraint_type ASC, created_at ASC`,
      params
    );

    return res.json({
      projectId: project.id,
      count: rows.length,
      constraints: rows.map((c) => ({
        id: c.id,
        category: c.category,
        constraintType: c.constraint_type,
        weightPercentage: Number(c.weight_percentage),
        active: c.active,
        payload: c.payload,
        comments: c.comments,
        createdAt: c.created_at,
      })),
    });
  })
);

constraintsRouter.post(
  '/api/projects/:projectId/constraints',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsed = CreateConstraintSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        id,
        project.id,
        parsed.data.category,
        parsed.data.constraintType,
        parsed.data.weightPercentage,
        parsed.data.active,
        JSON.stringify(parsed.data.payload),
        parsed.data.comments,
      ]
    );

    const c = rows[0];
    return res.status(201).json({
      id: c.id,
      category: c.category,
      constraintType: c.constraint_type,
      weightPercentage: Number(c.weight_percentage),
      active: c.active,
      payload: c.payload,
      comments: c.comments,
      createdAt: c.created_at,
    });
  })
);

constraintsRouter.patch(
  '/api/projects/:projectId/constraints/:constraintId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsedId = JobIdParamSchema.safeParse(req.params.constraintId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid constraintId UUID' });

    const parsed = UpdateConstraintSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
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
        parsed.data.weightPercentage ?? null,
        parsed.data.active ?? null,
        parsed.data.payload ? JSON.stringify(parsed.data.payload) : null,
        parsed.data.comments ?? null,
        parsedId.data,
        project.id,
      ]
    );

    if (rows.length === 0) return res.status(404).json({ error: 'Constraint not found' });
    const c = rows[0];
    return res.json({
      id: c.id,
      category: c.category,
      constraintType: c.constraint_type,
      weightPercentage: Number(c.weight_percentage),
      active: c.active,
      payload: c.payload,
      comments: c.comments,
    });
  })
);

constraintsRouter.delete(
  '/api/projects/:projectId/constraints/:constraintId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsedId = JobIdParamSchema.safeParse(req.params.constraintId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid constraintId UUID' });

    const { rows } = await pool.query(
      `DELETE FROM constraints WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Constraint not found' });

    return res.json({ deleted: true, constraintId: parsedId.data });
  })
);
