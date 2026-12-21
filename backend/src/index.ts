import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { agentGateway } from './agents/gateway.js';
import { closeDb } from './config/db.js';
import { resumePendingVerifications } from './actions/verification.js';

const app = createApp();

/**
 * Plain HTTP by default. With the TLS trio configured, the backend terminates
 * TLS itself and asks connecting clients for a certificate — that is what makes
 * mTLS enrollment possible for Remote Agents (docs/ARCHITECTURE.md §5.2). `rejectUnauthorized`
 * stays false on purpose: the frontend and the Agent Engine reach the same
 * listener without client certs, so the certificate is *verified* here and
 * *required* per-route by the agent gateway.
 */
function listener(): Server {
  const { AGENT_TLS_CERT_FILE, AGENT_TLS_KEY_FILE, AGENT_TLS_CLIENT_CA_FILE } = env;
  if (!AGENT_TLS_CERT_FILE || !AGENT_TLS_KEY_FILE || !AGENT_TLS_CLIENT_CA_FILE) {
    if (env.AGENT_MTLS_REQUIRED) {
      throw new Error('AGENT_MTLS_REQUIRED is set but the AGENT_TLS_* files are not configured');
    }
    return createHttpServer(app);
  }
  logger.info('TLS enabled; requesting client certificates from agents');
  return createHttpsServer(
    {
      cert: readFileSync(AGENT_TLS_CERT_FILE),
      key: readFileSync(AGENT_TLS_KEY_FILE),
      ca: readFileSync(AGENT_TLS_CLIENT_CA_FILE),
      requestCert: true,
      rejectUnauthorized: false,
    },
    app,
  ) as unknown as Server;
}

const server = listener();

// Remote Agent command channel (outbound WS from agents -> backend).
agentGateway.attach(server);

server.listen(env.PORT, () => {
  logger.info(`backend listening on :${env.PORT} (${env.NODE_ENV})`);
  resumePendingVerifications()
    .then((n) => n && logger.info({ pending: n }, 'resumed pending verifications'))
    .catch((err) => logger.warn({ err }, 'could not resume pending verifications'));
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  server.close();
  await closeDb();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
