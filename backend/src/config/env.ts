import 'dotenv/config';
import { z } from 'zod';
import { weakSecrets } from './secrets.js';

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

  // Seconds to wait after an approved action before re-measuring telemetry.
  VERIFY_SETTLE_SECONDS: z.coerce.number().int().min(0).default(45),

  // Comma-separated browser origins allowed to call the API. Unset = any origin
  // (the API authenticates with bearer tokens, not cookies).
  CORS_ORIGINS: z.string().optional(),
  // Escape hatch for throwaway demos only: allow placeholder secrets in production.
  ALLOW_INSECURE_DEFAULTS: z.enum(['true', 'false']).default('false'),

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

if (parsed.data.NODE_ENV === 'production') {
  const d = parsed.data;
  const weak = weakSecrets({
    JWT_ACCESS_SECRET: d.JWT_ACCESS_SECRET,
    JWT_REFRESH_SECRET: d.JWT_REFRESH_SECRET,
    JWT_AGENT_SECRET: d.JWT_AGENT_SECRET,
    INTERNAL_API_SECRET: d.INTERNAL_API_SECRET,
  });
  if (weak.length && parsed.data.ALLOW_INSECURE_DEFAULTS !== 'true') {
    // eslint-disable-next-line no-console
    console.error(
      `Refusing to start in production with weak secrets:\n  - ${weak.join('\n  - ')}\n` +
        'Run ./scripts/setup-env.sh to generate strong values, or set ALLOW_INSECURE_DEFAULTS=true for a throwaway demo.',
    );
    process.exit(1);
  }
  if (weak.length) {
    // eslint-disable-next-line no-console
    console.warn('WARNING: running with weak secrets (ALLOW_INSECURE_DEFAULTS=true). Do not expose this instance.');
  }
}

export const env = parsed.data;
export type Env = typeof env;
