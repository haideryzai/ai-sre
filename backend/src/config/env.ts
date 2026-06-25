import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  LOG_LEVEL: z.string().default('info'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().optional(),

  JWT_ACCESS_SECRET: z.string().min(8),
  JWT_REFRESH_SECRET: z.string().min(8),
  JWT_ACCESS_TTL: z.coerce.number().default(900),
  JWT_REFRESH_TTL: z.coerce.number().default(2592000),
  JWT_AGENT_SECRET: z.string().min(8),
  JWT_AGENT_TTL: z.coerce.number().default(86400),

  AGENT_ENGINE_URL: z.string().url().default('http://localhost:8000'),
  INTERNAL_API_SECRET: z.string().min(8),

  PROMETHEUS_URL: z.string().url().default('http://localhost:9090'),
  LOKI_URL: z.string().url().default('http://localhost:3100'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
