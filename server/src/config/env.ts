import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required (see .env.example)'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PROXY_SIGNATURE_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(32, 'PROXY_SIGNATURE_SECRET must be at least 32 characters').optional(),
  ),
  DEMO_EMAIL: z.preprocess(emptyToUndefined, z.email().optional()),
  DEMO_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),
}).refine((e) => (e.DEMO_EMAIL === undefined) === (e.DEMO_PASSWORD === undefined), {
  message: 'Set both DEMO_EMAIL and DEMO_PASSWORD, or neither',
  path: ['DEMO_PASSWORD'],
});

function emptyToUndefined(value: unknown) {
  return value === '' ? undefined : value;
}

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env = loadEnv();
