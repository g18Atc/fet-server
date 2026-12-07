import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parseBody } from './utils';
import {
  authenticateUser,
  createSession,
  createUser,
  destroySession,
  issueTokenPair,
  refreshSessionTokens,
  COOKIE_NAME,
  SESSION_TTL_MS,
} from '../services/authService';
import { authenticate } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';

export const authRouter = Router();

const RegisterSchema = z
  .object({
    email: z.string().email(),
    name: z.string().trim().min(1).max(255).optional(),
    fullName: z.string().trim().min(1).max(255).optional(),
    password: z.string().min(8),
  })
  .refine((data) => Boolean(data.name || data.fullName), {
    message: 'Name or fullName is required',
  });

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const RefreshSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

type CookieSameSite = 'lax' | 'strict' | 'none';

function resolveCookieOptions(): {
  httpOnly: true;
  sameSite: CookieSameSite;
  secure: boolean;
  path: string;
} {
  const raw = process.env.AUTH_COOKIE_SAMESITE?.trim().toLowerCase();
  const isProd = process.env.NODE_ENV === 'production';
  let sameSite: CookieSameSite = isProd ? 'none' : 'lax';
  if (raw === 'none' || raw === 'lax' || raw === 'strict') {
    sameSite = raw;
  }
  return {
    httpOnly: true,
    sameSite,
    secure: sameSite === 'none' || isProd,
    path: '/',
  };
}

function setSessionCookie(res: Response, token: string): void {
  res.cookie(COOKIE_NAME, token, {
    ...resolveCookieOptions(),
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE_NAME, resolveCookieOptions());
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
  authRateLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const body = parseBody(RegisterSchema, req.body ?? {}, res);
    if (!body) return;

    let user;
    try {
      user = await createUser({
        email: body.email,
        name: body.name ?? body.fullName,
        password: body.password,
      });
    } catch (err: any) {
      if (err.message === 'Email already registered') {
        return res.status(409).json({ error: 'Email already registered' });
      }
      return res.status(400).json({ error: err.message || 'Registration failed' });
    }

    const token = await createSession(user.id);
    const { accessToken, refreshToken } = issueTokenPair(user);
    setSessionCookie(res, token);
    return res.status(201).json({
      authenticated: true,
      user,
      accessToken,
      refreshToken,
    });
  })
);

authRouter.post(
  '/api/auth/login',
  authRateLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const body = parseBody(LoginSchema, req.body ?? {}, res);
    if (!body) return;

    const user = await authenticateUser(body.email, body.password);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = await createSession(user.id);
    const { accessToken, refreshToken } = issueTokenPair(user);
    setSessionCookie(res, token);
    return res.json({
      authenticated: true,
      user,
      accessToken,
      refreshToken,
    });
  })
);

authRouter.post(
  '/api/auth/refresh',
  asyncHandler(async (req: Request, res: Response) => {
    const body = parseBody(RefreshSchema, req.body ?? {}, res);
    if (!body) return;

    const candidate = body.refreshToken ?? getTokenFromReq(req);
    if (!candidate) {
      return res.status(401).json({ error: 'Refresh token missing' });
    }

    const refreshed = await refreshSessionTokens(candidate);
    if (!refreshed) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    setSessionCookie(res, refreshed.sessionToken);
    return res.json({
      authenticated: true,
      user: refreshed.user,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
    });
  })
);

function handleCurrentUser(req: Request, res: Response) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  return res.json({ authenticated: true, user: req.user });
}

authRouter.get('/api/auth/me', authenticate, handleCurrentUser);
authRouter.get('/api/auth/session', authenticate, handleCurrentUser);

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
