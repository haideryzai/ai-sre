import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { agentGateway } from './agents/gateway.js';
import { closeDb } from './config/db.js';

const app = createApp();
const server = createServer(app);

// Remote Agent command channel (outbound WS from agents -> backend).
agentGateway.attach(server);

server.listen(env.PORT, () => {
  logger.info(`backend listening on :${env.PORT} (${env.NODE_ENV})`);
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  server.close();
  await closeDb();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
