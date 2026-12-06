import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parseBody } from './utils';
import {
  authenticateUser,
  createSession,
  createUser,
  destroySession,
  getSession,
  COOKIE_NAME,
  SESSION_TTL_MS,
} from '../services/authService';
import { authenticate } from '../middleware/auth';

export const authRouter = Router();

const RegisterSchema = z.object({
  email: z.string().email(),
  name: z.string().trim().min(1).max(255),
  password: z.string().min(8),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function setSessionCookie(res: Response, token: string): void {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

function getTokenFromReq(req: Request): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return undefined;
  for (const part of header.split(';')) {
    const [key, ...valueParts] = part.split('=');
    if (key.trim() === COOKIE_NAME) {
      return valueParts.join('=').trim();
    }
  }
  return undefined;
}

authRouter.post(
  '/api/auth/register',
  asyncHandler(async (req: Request, res: Response) => {
    const body = parseBody(RegisterSchema, req.body ?? {}, res);
    if (!body) return;

    let user;
    try {
      user = await createUser(body);
    } catch (err: any) {
      if (err.message === 'Email already registered') {
        return res.status(409).json({ error: 'Email already registered' });
      }
      return res.status(400).json({ error: err.message || 'Registration failed' });
    }

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    return res.status(201).json({ user });
  })
);

authRouter.post(
  '/api/auth/login',
  asyncHandler(async (req: Request, res: Response) => {
    const body = parseBody(LoginSchema, req.body ?? {}, res);
    if (!body) return;

    const user = await authenticateUser(body.email, body.password);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    return res.json({ user });
  })
);

authRouter.get(
  '/api/auth/session',
  authenticate,
  asyncHandler(async (_req: Request, res: Response) => {
    const token = getTokenFromReq(_req);
    const user = await getSession(token);
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    return res.json({ user });
  })
);

authRouter.post(
  '/api/auth/logout',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const token = getTokenFromReq(req);
    if (token) {
      await destroySession(token);
    }
    clearSessionCookie(res);
    return res.json({ ok: true });
  })
);
