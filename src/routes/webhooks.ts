import { randomBytes, randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import { authorize, Roles } from '../middleware/auth';
import {
  maskSigningKey,
  ProjectWebhookRow,
  validateWebhookUrl,
  WEBHOOK_EVENTS,
} from '../services/webhookService';
import { asyncHandler, parseBody, parseUuidParam, requireProject } from './utils';

export const webhooksRouter = Router();

const WebhookEventEnum = z.enum(WEBHOOK_EVENTS);

const CreateWebhookSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  events: z.array(WebhookEventEnum).min(1).default(['job.completed', 'job.failed']),
  active: z.boolean().default(true),
  description: z.string().max(500).default(''),
  signingKey: z.string().min(16).max(255).optional(),
});

const UpdateWebhookSchema = z.object({
  url: z.string().trim().min(1).max(2048).optional(),
  events: z.array(WebhookEventEnum).min(1).optional(),
  active: z.boolean().optional(),
  description: z.string().max(500).optional(),
});

function mapWebhookRow(row: ProjectWebhookRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    url: row.url,
    events: Array.isArray(row.events) ? row.events : [],
    active: Boolean(row.active),
    description: row.description ?? '',
    signingKeyPreview: maskSigningKey(row.signing_key),
    lastStatusCode: row.last_status_code,
    lastTriggeredAt: row.last_triggered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

webhooksRouter.get(
  '/api/projects/:projectId/webhooks',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;

    const { rows } = await pool.query<ProjectWebhookRow>(
      `SELECT id, project_id, url, signing_key, events, active, description,
              last_status_code, last_triggered_at, created_at, updated_at
       FROM project_webhooks
       WHERE project_id = $1
       ORDER BY created_at DESC`,
      [project.id]
    );

    return res.json({
      projectId: project.id,
      count: rows.length,
      webhooks: rows.map(mapWebhookRow),
    });
  })
);

webhooksRouter.post(
  '/api/projects/:projectId/webhooks',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const body = parseBody(CreateWebhookSchema, req.body ?? {}, res);
    if (!body) return;

    const checked = validateWebhookUrl(body.url);
    if (!checked.ok) {
      return res.status(400).json({ error: checked.reason });
    }

    const generatedKey = body.signingKey ?? randomBytes(24).toString('hex');
    const { rows } = await pool.query<ProjectWebhookRow>(
      `INSERT INTO project_webhooks (id, project_id, url, signing_key, events, active, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        randomUUID(),
        project.id,
        checked.url,
        generatedKey,
        JSON.stringify(body.events),
        body.active,
        body.description,
      ]
    );

    return res.status(201).json({
      ...mapWebhookRow(rows[0]),
      signingKey: generatedKey,
    });
  })
);

webhooksRouter.patch(
  '/api/projects/:projectId/webhooks/:webhookId',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const webhookId = parseUuidParam(req.params.webhookId, 'webhookId', res);
    if (!webhookId) return;
    const body = parseBody(UpdateWebhookSchema, req.body ?? {}, res);
    if (!body) return;

    let validatedUrl: string | null = null;
    if (body.url !== undefined) {
      const checked = validateWebhookUrl(body.url);
      if (!checked.ok) return res.status(400).json({ error: checked.reason });
      validatedUrl = checked.url;
    }

    const { rows } = await pool.query<ProjectWebhookRow>(
      `UPDATE project_webhooks
       SET url = COALESCE($1, url),
           events = COALESCE($2, events),
           active = COALESCE($3, active),
           description = COALESCE($4, description),
           updated_at = NOW()
       WHERE id = $5 AND project_id = $6
       RETURNING *`,
      [
        validatedUrl,
        body.events ? JSON.stringify(body.events) : null,
        body.active ?? null,
        body.description ?? null,
        webhookId,
        project.id,
      ]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Webhook not found' });
    }

    return res.json(mapWebhookRow(rows[0]));
  })
);

webhooksRouter.delete(
  '/api/projects/:projectId/webhooks/:webhookId',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const webhookId = parseUuidParam(req.params.webhookId, 'webhookId', res);
    if (!webhookId) return;

    const { rowCount } = await pool.query(
      `DELETE FROM project_webhooks WHERE id = $1 AND project_id = $2`,
      [webhookId, project.id]
    );
    if (!rowCount) {
      return res.status(404).json({ error: 'Webhook not found' });
    }
    return res.json({ deleted: true, id: webhookId, projectId: project.id });
  })
);
