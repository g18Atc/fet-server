import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { recordHttpRequest } from './metrics';

export type LogLevel = 'info' | 'warn' | 'error';

function writeStructuredLog(
  level: LogLevel,
  message: string,
  context: Record<string, unknown> = {}
): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...context,
  };
  const serialized = JSON.stringify(entry);
  if (level === 'error') {
    console.error(serialized);
  } else if (level === 'warn') {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

export function logInfo(message: string, context?: Record<string, unknown>): void {
  writeStructuredLog('info', message, context);
}

export function logWarn(message: string, context?: Record<string, unknown>): void {
  writeStructuredLog('warn', message, context);
}

export function logError(message: string, context?: Record<string, unknown>): void {
  writeStructuredLog('error', message, context);
}

export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const headerId = req.headers['x-request-id'];
  const requestId =
    typeof headerId === 'string' && headerId.trim().length > 0 ? headerId.trim() : randomUUID();
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    recordHttpRequest(req.method, res.statusCode);
    if (process.env.LOG_HTTP_REQUESTS === 'true') {
      logInfo('http_request', {
        requestId,
        method: req.method,
        path: req.originalUrl || req.url,
        statusCode: res.statusCode,
        durationMs,
      });
    }
  });

  next();
}
