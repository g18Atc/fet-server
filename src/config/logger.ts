import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import pino, { DestinationStream, Logger, LoggerOptions } from 'pino';
import { recordHttpRequest } from './metrics';

export type LogLevel = 'info' | 'warn' | 'error';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      log?: Logger;
    }
  }
}

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'authorization',
  'cookie',
  'password',
  'passwordHash',
  'token',
  'signingKey',
  '*.authorization',
  '*.cookie',
];

export function createLogger(
  options: LoggerOptions = {},
  destination?: DestinationStream
): Logger {
  const defaultLevel = process.env.NODE_ENV === 'test' ? 'silent' : 'info';
  const pinoOptions: LoggerOptions = {
    level: options.level ?? process.env.LOG_LEVEL ?? defaultLevel,
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    base: {
      service: process.env.SERVICE_NAME || 'fet-server',
    },
    mixin: () => ({
      role: process.env.PROCESS_ROLE || 'all',
    }),
    formatters: {
      level: (label) => ({ level: label }),
    },
    ...options,
  };

  return destination ? pino(pinoOptions, destination) : pino(pinoOptions);
}

export const logger = createLogger();

export function createChildLogger(
  bindings: Record<string, unknown>,
  baseLogger: Logger = logger
): Logger {
  return baseLogger.child(bindings);
}

function readSingleParam(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

export function extractCorrelationIds(req: Pick<Request, 'params' | 'originalUrl' | 'url'>): {
  projectId?: string;
  jobId?: string;
} {
  const path = req.originalUrl || req.url || '';
  const paramProjectId = readSingleParam(req.params?.projectId);
  const paramJobId = readSingleParam(req.params?.jobId);

  const projectMatch = path.match(/\/api\/projects\/([^/?#]+)/);
  const jobMatch = path.match(/\/api\/jobs\/([^/?#]+)/);

  const projectId =
    paramProjectId ?? (projectMatch ? decodeURIComponent(projectMatch[1]) : undefined);
  const jobId = paramJobId ?? (jobMatch ? decodeURIComponent(jobMatch[1]) : undefined);

  return {
    ...(projectId && projectId !== 'import-fet' ? { projectId } : {}),
    ...(jobId ? { jobId } : {}),
  };
}

export function logInfo(message: string, context?: Record<string, unknown>): void {
  logger.info(context ?? {}, message);
}

export function logWarn(message: string, context?: Record<string, unknown>): void {
  logger.warn(context ?? {}, message);
}

export function logError(message: string, context?: Record<string, unknown>): void {
  logger.error(context ?? {}, message);
}

export function createRequestLoggerMiddleware(baseLogger: Logger = logger) {
  return function requestLogger(req: Request, res: Response, next: NextFunction): void {
    const headerId = req.headers['x-request-id'];
    const requestId =
      typeof headerId === 'string' && headerId.trim().length > 0 ? headerId.trim() : randomUUID();

    req.requestId = requestId;
    req.log = createChildLogger({ requestId, ...extractCorrelationIds(req) }, baseLogger);
    res.setHeader('X-Request-Id', requestId);

    const startedAt = Date.now();
    res.on('finish', () => {
      const durationMs = Date.now() - startedAt;
      recordHttpRequest(req.method, res.statusCode);
      if (process.env.LOG_HTTP_REQUESTS !== 'false') {
        baseLogger.info(
          {
            requestId,
            ...extractCorrelationIds(req),
            method: req.method,
            path: req.originalUrl || req.url,
            statusCode: res.statusCode,
            durationMs,
          },
          'http_request'
        );
      }
    });

    next();
  };
}

export const requestLoggerMiddleware = createRequestLoggerMiddleware(logger);
