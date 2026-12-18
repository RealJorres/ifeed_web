import type { RequestHandler } from 'express';
import { z } from 'zod';

const empty = z.strictObject({});

interface Schemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
}

export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    req.params = (schemas.params ?? z.record(z.string(), z.string())).parse(req.params) as typeof req.params;
    const query = (schemas.query ?? empty).parse(req.query);
    Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true });
    req.body = (schemas.body ?? empty.optional()).parse(req.body);
    next();
  };
}
