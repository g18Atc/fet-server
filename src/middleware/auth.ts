import { NextFunction, Request, Response } from 'express';
import { COOKIE_NAME } from '../services/authService';
import { getSession } from '../services/authService';
import { AuthUser, Role } from '../services/authService';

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

export { COOKIE_NAME };
export type { AuthUser, Role };
