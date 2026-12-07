import { NextFunction, Request, Response } from 'express';
import { pool } from '../config/db';
import { resolveProject } from '../services/projectService';
import {
  COOKIE_NAME,
  Roles,
  getSession,
  verifyAccessToken,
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

function getBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') return undefined;
  if (!authHeader.startsWith('Bearer ')) return undefined;
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : undefined;
}

export function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): void | Response {
  const bearerToken = getBearerToken(req);
  if (bearerToken) {
    const jwtUser = verifyAccessToken(bearerToken);
    if (!jwtUser) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    req.user = jwtUser;
    next();
    return;
  }

  const cookieToken = getCookie(req, COOKIE_NAME);
  if (!cookieToken) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  getSession(cookieToken)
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

const PROJECT_PATH_REGEX = /^\/api\/projects\/([^/]+)/;
const RESERVED_PROJECT_SEGMENTS = new Set(['import-fet']);

export async function enforceProjectMembership(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void | Response> {
  try {
    if (!req.user) return next();

    let rawProjectId = req.params.projectId;
    if (!rawProjectId) {
      const match = PROJECT_PATH_REGEX.exec(req.path);
      if (match?.[1]) {
        rawProjectId = decodeURIComponent(match[1]);
      }
    }
    if (!rawProjectId || RESERVED_PROJECT_SEGMENTS.has(rawProjectId)) {
      return next();
    }

    const project = await resolveProject(rawProjectId);
    if (!project) return next();

    const projectOrgId = (project as { organization_id?: string | null }).organization_id ?? null;
    if (projectOrgId) {
      if (req.user.organizationId && req.user.organizationId === projectOrgId) {
        return next();
      }
      const orgMember = await pool.query(
        `SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2`,
        [projectOrgId, req.user.id]
      );
      if (orgMember.rows.length === 0) {
        return res.status(403).json({ error: 'Forbidden: cross-tenant access denied' });
      }
      return next();
    }

    if (req.user.role === Roles.ADMIN) {
      return next();
    }

    const { rows } = await pool.query(
      `SELECT id FROM project_memberships WHERE project_id = $1 AND user_id = $2`,
      [project.id, req.user.id]
    );
    if (rows.length === 0) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  } catch (err) {
    next(err);
  }
}

export { COOKIE_NAME, Roles };
export type { AuthUser, Role };
