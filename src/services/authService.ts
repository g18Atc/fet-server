import { PoolClient } from 'pg';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { pool } from '../config/db';
import { logWarn } from '../config/logger';

function generateUuid(): string {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const scryptAsync = (password: string, salt: string, keylen: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (err, derived) => {
      if (err) return reject(err);
      resolve(derived);
    });
  });

const COOKIE_NAME = process.env.AUTH_COOKIE_NAME ?? 'fet.session';
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS ?? 86_400_000);
const ACCESS_TOKEN_TTL_SECONDS = Number(process.env.JWT_ACCESS_TTL_SECONDS ?? 900);
const REFRESH_TOKEN_TTL_SECONDS = Number(process.env.JWT_REFRESH_TTL_SECONDS ?? 604_800);
const PASSWORD_MIN_LENGTH = 8;
const SCRYPT_KEYLEN = 64;

const EPHEMERAL_DEV_SECRET = randomBytes(32).toString('hex');
let warnedMissingJwtSecret = false;

function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured) return configured;

  if (process.env.NODE_ENV === 'production' && !warnedMissingJwtSecret) {
    warnedMissingJwtSecret = true;
    logWarn('ephemeral_jwt_secret_generated', {
      reason: 'JWT_SECRET is not set in production; tokens will invalidate on restart',
    });
  }
  return EPHEMERAL_DEV_SECRET;
}

export const Roles = {
  ADMIN: 'ADMIN',
  SCHEDULER: 'SCHEDULER',
  VIEWER: 'VIEWER',
  STUDENT: 'STUDENT',
} as const;

export type Role = (typeof Roles)[keyof typeof Roles];

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  fullName: string;
  role: Role;
  organizationId: string | null;
}

export interface JwtClaims {
  sub: string;
  email: string;
  name: string;
  role: Role;
  organizationId: string | null;
  tokenType: 'access' | 'refresh';
  sessionId?: string;
}

const RegisterSchema = z.object({
  email: z.string().email(),
  name: z.string().trim().min(1).max(255),
  password: z.string().min(PASSWORD_MIN_LENGTH),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function mapUserRow(row: {
  id: string;
  email: string;
  name: string;
  role: string;
  organization_id?: string | null;
}): AuthUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    fullName: row.name,
    role: row.role as Role,
    organizationId: row.organization_id ?? null,
  };
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (typeof stored !== 'string') return false;
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(expected, derived);
}

export async function resolveUserOrganizationId(userId: string): Promise<string | null> {
  try {
    const { rows } = await pool.query(
      `SELECT organization_id FROM organization_members WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [userId]
    );
    return (rows[0]?.organization_id as string | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function ensureDefaultOrganization(
  userId: string,
  role: Role = Roles.VIEWER,
  orgName = 'Default Institution'
): Promise<string | null> {
  const existingOrgId = await resolveUserOrganizationId(userId);
  if (existingOrgId) return existingOrgId;

  const orgId = generateUuid();
  const orgRole = role === Roles.STUDENT ? Roles.VIEWER : role;
  const slug = `org-${orgId.slice(0, 8)}`;

  try {
    await pool.query(
      `INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $3)`,
      [orgId, slug, orgName]
    );
    await pool.query(
      `INSERT INTO organization_members (id, organization_id, user_id, role)
       VALUES ($1, $2, $3, $4)`,
      [generateUuid(), orgId, userId, orgRole]
    );
    return orgId;
  } catch {
    return null;
  }
}

export function signAccessToken(user: AuthUser): string {
  const payload: JwtClaims = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    organizationId: user.organizationId ?? null,
    tokenType: 'access',
  };
  return jwt.sign(payload, getJwtSecret(), { expiresIn: ACCESS_TOKEN_TTL_SECONDS });
}

export function signRefreshToken(user: AuthUser, sessionId?: string): string {
  const payload: JwtClaims = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    organizationId: user.organizationId ?? null,
    tokenType: 'refresh',
    ...(sessionId ? { sessionId } : {}),
  };
  return jwt.sign(payload, getJwtSecret(), { expiresIn: REFRESH_TOKEN_TTL_SECONDS });
}

function verifyTokenWithType(
  token: string,
  expectedType: 'access' | 'refresh'
): (AuthUser & { sessionId?: string }) | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as Partial<JwtClaims>;
    if (decoded.tokenType !== expectedType || !decoded.sub || !decoded.email || !decoded.role) {
      return null;
    }
    const name = typeof decoded.name === 'string' ? decoded.name : decoded.email;
    return {
      id: decoded.sub,
      email: decoded.email,
      name,
      fullName: name,
      role: decoded.role,
      organizationId: decoded.organizationId ?? null,
      sessionId: decoded.sessionId,
    };
  } catch {
    return null;
  }
}

export function verifyAccessToken(token: string): AuthUser | null {
  const verified = verifyTokenWithType(token, 'access');
  if (!verified) return null;
  const { sessionId: _sessionId, ...user } = verified;
  return user;
}

export function verifyRefreshToken(token: string): (AuthUser & { sessionId?: string }) | null {
  return verifyTokenWithType(token, 'refresh');
}

export function issueTokenPair(user: AuthUser, sessionId?: string) {
  return {
    accessToken: signAccessToken(user),
    refreshToken: signRefreshToken(user, sessionId),
  };
}

export async function createUser(params: {
  email: string;
  name?: string;
  fullName?: string;
  password: string;
}): Promise<AuthUser> {
  const parsed = RegisterSchema.safeParse({
    email: params.email,
    name: params.name ?? params.fullName ?? '',
    password: params.password,
  });
  if (!parsed.success) {
    throw new Error('Invalid registration payload');
  }

  const { email, name, password } = parsed.data;

  const existing = await pool.query(`SELECT id FROM users WHERE email = $1`, [email]);
  if (existing.rows.length > 0) {
    throw new Error('Email already registered');
  }

  const id = generateUuid();
  const passwordHash = await hashPassword(password);

  const { rows } = await pool.query(
    `INSERT INTO users (id, email, name, password_hash, role, is_active)
     VALUES ($1, $2, $3, $4, $5, true)
     RETURNING id, email, name, role`,
    [id, email, name, passwordHash, Roles.VIEWER]
  );

  const organizationId = await ensureDefaultOrganization(id, Roles.VIEWER, `${name}'s Organization`);
  return mapUserRow({ ...rows[0], organization_id: organizationId });
}

export async function authenticateUser(email: string, password: string): Promise<AuthUser | null> {
  const parsed = LoginSchema.safeParse({ email, password });
  if (!parsed.success) return null;

  const { rows } = await pool.query(
    `SELECT id, email, name, role, password_hash, is_active FROM users WHERE email = $1`,
    [email]
  );
  const row = rows[0];
  if (!row || !row.is_active) return null;

  const valid = await verifyPassword(password, row.password_hash as string);
  if (!valid) return null;

  const organizationId = await resolveUserOrganizationId(row.id as string);
  return mapUserRow({ ...row, organization_id: organizationId });
}

export async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const id = generateUuid();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await pool.query(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [id, userId, tokenHash, expiresAt]
  );

  return token;
}

export async function getSession(token: string): Promise<AuthUser | null> {
  const tokenHash = createHash('sha256').update(token).digest('hex');

  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.name, u.role
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND u.is_active = true`,
    [tokenHash]
  );

  const row = rows[0];
  if (!row) return null;

  const organizationId = await resolveUserOrganizationId(row.id as string);
  return mapUserRow({ ...row, organization_id: organizationId });
}

export async function destroySession(token: string): Promise<void> {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await pool.query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash]);
}

export async function getUserById(id: string): Promise<AuthUser | null> {
  const { rows } = await pool.query(`SELECT id, email, name, role FROM users WHERE id = $1`, [id]);
  const row = rows[0];
  if (!row) return null;
  const organizationId = await resolveUserOrganizationId(row.id as string);
  return mapUserRow({ ...row, organization_id: organizationId });
}

export async function refreshSessionTokens(refreshToken: string): Promise<{
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  sessionToken: string;
} | null> {
  const claims = verifyRefreshToken(refreshToken);
  if (claims) {
    const user = (await getUserById(claims.id)) ?? {
      id: claims.id,
      email: claims.email,
      name: claims.name,
      fullName: claims.fullName,
      role: claims.role,
      organizationId: claims.organizationId,
    };
    const sessionToken = await createSession(user.id);
    const pair = issueTokenPair(user);
    return { user, sessionToken, ...pair };
  }

  const sessionUser = await getSession(refreshToken);
  if (!sessionUser) return null;

  await destroySession(refreshToken);
  const sessionToken = await createSession(sessionUser.id);
  const pair = issueTokenPair(sessionUser);
  return { user: sessionUser, sessionToken, ...pair };
}

export async function ensureProjectMembership(
  client: PoolClient,
  projectId: string,
  userId: string,
  role: Role = Roles.VIEWER
): Promise<void> {
  const existing = await client.query(
    `SELECT id FROM project_memberships WHERE project_id = $1 AND user_id = $2`,
    [projectId, userId]
  );
  if (existing.rows.length > 0) return;

  await client.query(
    `INSERT INTO project_memberships (id, project_id, user_id, role)
     VALUES ($1, $2, $3, $4)`,
    [generateUuid(), projectId, userId, role]
  );
}

export { COOKIE_NAME, SESSION_TTL_MS };
