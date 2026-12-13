import { createHmac, randomUUID } from 'crypto';
import * as net from 'net';
import { pool } from '../config/db';

export const WEBHOOK_EVENTS = ['job.completed', 'job.failed', 'timetable.published'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];

export interface ProjectWebhookRow {
  id: string;
  project_id: string;
  url: string;
  signing_key: string;
  events: string[];
  active: boolean;
  description: string;
  last_status_code: number | null;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe80:')) return true;
  if (normalized.startsWith('::ffff:')) {
    const v4Part = normalized.slice(7);
    if (net.isIPv4(v4Part)) return isBlockedIpv4(v4Part);
  }
  return false;
}

export function validateWebhookUrl(rawUrl: string): { ok: true; url: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid webhook URL syntax' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Webhook URL must use HTTPS' };
  }

  const rawHost = parsed.hostname;
  const host = (
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  ).toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: 'Local or internal hostnames are not permitted for webhooks' };
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4 && isBlockedIpv4(host)) {
    return { ok: false, reason: 'Private or loopback IPv4 addresses are not permitted for webhooks' };
  }
  if (ipVersion === 6 && isBlockedIpv6(host)) {
    return { ok: false, reason: 'Private or loopback IPv6 addresses are not permitted for webhooks' };
  }

  return { ok: true, url: parsed.toString() };
}

export function signWebhookPayload(payloadJson: string, hmacKey: string): string {
  return `sha256=${createHmac('sha256', hmacKey).update(payloadJson).digest('hex')}`;
}

export function maskSigningKey(rawKey: string): string {
  if (!rawKey) return '';
  if (rawKey.length <= 8) return '****';
  return `${rawKey.slice(0, 4)}...${rawKey.slice(-4)}`;
}

async function deliverSingleWebhook(
  hook: Pick<ProjectWebhookRow, 'id' | 'url' | 'signing_key'>,
  event: WebhookEventType,
  payloadJson: string,
  timestamp: string
): Promise<void> {
  const checked = validateWebhookUrl(hook.url);
  if (!checked.ok) return;

  const signature = signWebhookPayload(payloadJson, hook.signing_key);
  let statusCode = 0;

  try {
    const response = await fetch(checked.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FET-Event': event,
        'X-FET-Delivery': randomUUID(),
        'X-FET-Signature-256': signature,
        'X-FET-Timestamp': timestamp,
      },
      body: payloadJson,
      signal: AbortSignal.timeout(5000),
    });
    statusCode = response.status;
  } catch {
    statusCode = 0;
  }

  await pool
    .query(
      `UPDATE project_webhooks
       SET last_status_code = $1,
           last_triggered_at = NOW(),
           updated_at = NOW()
       WHERE id = $2`,
      [statusCode, hook.id]
    )
    .catch(() => {});
}

export async function dispatchProjectWebhooks(
  projectId: string | null | undefined,
  event: WebhookEventType,
  data: Record<string, unknown>
): Promise<number> {
  if (!projectId) return 0;

  const { rows } = await pool.query<ProjectWebhookRow>(
    `SELECT id, project_id, url, signing_key, events, active
     FROM project_webhooks
     WHERE project_id = $1 AND active = TRUE AND events ? $2`,
    [projectId, event]
  );

  if (rows.length === 0) return 0;

  const timestamp = new Date().toISOString();
  const payloadJson = JSON.stringify({
    event,
    projectId,
    timestamp,
    data,
  });

  await Promise.allSettled(
    rows.map((hook) => deliverSingleWebhook(hook, event, payloadJson, timestamp))
  );

  return rows.length;
}
