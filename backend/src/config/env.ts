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

  // Enterprise enrollment (docs/ARCHITECTURE.md §5.2): terminate TLS here and require a
  // client certificate from Remote Agents. All three must be set to enable it;
  // without them the server is plain HTTP and agents authenticate with the
  // scoped JWT alone.
  AGENT_TLS_CERT_FILE: z.string().optional(),
  AGENT_TLS_KEY_FILE: z.string().optional(),
  AGENT_TLS_CLIENT_CA_FILE: z.string().optional(),
  // When true, a WebSocket upgrade without a CA-signed client certificate is
  // refused even if the JWT is valid.
  AGENT_MTLS_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
