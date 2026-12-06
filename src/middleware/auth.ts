import { NextFunction, Request, Response } from 'express';
import { pool } from '../config/db';
import { resolveProject } from '../services/projectService';
import {
  COOKIE_NAME,
  Roles,
  getSession,
  AuthUser,
  Role,
} from '../services/authService';

declare module 'express' {
  interface Request {
    user?: AuthUser;
  }
}

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return undefined;
  for (const part of header.split(';')) {
    const [key, ...valueParts] = part.split('=');
    if (key.trim() === name) {
      return valueParts.join('=').trim();
    }
  }
  return undefined;
}

export function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): void | Response {
  const token = getCookie(req, COOKIE_NAME);
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  getSession(token)
    .then((user) => {
      if (!user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      req.user = user;
      next();
    })
    .catch(() => {
      return res.status(500).json({ error: 'Internal server error' });
    });
}

export function authorize(...allowedRoles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void | Response => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

export async function enforceProjectMembership(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void | Response> {
  if (!req.user) return next();
  if (req.user.role === Roles.ADMIN) return next();

  const projectId = req.params.projectId;
  if (!projectId) return next();

  const project = await resolveProject(projectId);
  if (!project) return next();

  const { rows } = await pool.query(
    `SELECT id FROM project_memberships WHERE project_id = $1 AND user_id = $2`,
    [project.id, req.user.id]
  );
  if (rows.length === 0) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

export { COOKIE_NAME, Roles };
export type { AuthUser, Role };
