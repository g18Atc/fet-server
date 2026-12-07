import { NextFunction, Request, Response } from 'express';

export class XmlSecurityError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'XmlSecurityError';
  }
}

export function assertSafeXmlPayload(xml: string): void {
  const upper = xml.toUpperCase();
  if (upper.includes('<!DOCTYPE') || upper.includes('<!ENTITY')) {
    throw new XmlSecurityError(
      'Unsafe XML rejected: DOCTYPE and ENTITY declarations are forbidden.'
    );
  }
}

export function rejectUnsafeXmlBody(req: Request, res: Response, next: NextFunction): void | Response {
  const candidates: unknown[] = [
    req.body,
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).xml : undefined,
    req.body && typeof req.body === 'object'
      ? (req.body as Record<string, unknown>).fetXml
      : undefined,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    try {
      assertSafeXmlPayload(candidate);
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unsafe XML payload rejected.',
      });
    }
  }

  next();
}
