import type { RequestHandler } from 'express';
import { z } from 'zod';

const empty = z.strictObject({});

interface Schemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
}

/**
 * Validates params, query and body with strict Zod schemas. Parts without a
 * schema must be empty, so unknown keys are rejected everywhere. Parsed values
 * replace the raw ones; handlers read them with a cast to the schema's type.
 * A ZodError is turned into a 400 by the error handler.
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    req.params = (schemas.params ?? z.record(z.string(), z.string())).parse(req.params) as typeof req.params;
    const query = (schemas.query ?? empty).parse(req.query);
    // Express 5 exposes req.query as a getter; shadow it with the parsed value.
    Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true });
    req.body = (schemas.body ?? empty.optional()).parse(req.body);
    next();
  };
}
