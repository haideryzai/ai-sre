import express from 'express';
import cors from 'cors';
import { pinoHttp } from 'pino-http';
import { logger } from './config/logger.js';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { authRouter } from './auth/routes.js';
import { orgsRouter } from './orgs/routes.js';
import { serversRouter } from './servers/routes.js';
import { agentsRouter } from './agents/routes.js';
import { investigationsRouter } from './investigations/routes.js';
import { incidentsRouter } from './incidents/routes.js';
import { eventsRouter } from './events/routes.js';
import { metricsRouter } from './metrics/routes.js';
import { auditRouter } from './audit/routes.js';
import { actionsRouter } from './actions/routes.js';
import { policiesRouter } from './policies/routes.js';
import { dbConnectionsRouter } from './dbconnections/routes.js';
import { insightsRouter } from './insights/routes.js';
import { settingsRouter } from './settings/routes.js';
import { internalRouter } from './internal/routes.js';

export function createApp() {
  const app = express();

  app.use(cors(env.CORS_ORIGINS ? { origin: env.CORS_ORIGINS.split(',').map((o) => o.trim()) } : undefined));
  app.use(express.json({ limit: '1mb' }));
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  // Service-to-service (Agent Engine + the local Remote Agent). Mounted FIRST:
  // the user routers below attach requireAuth at router level while mounted at
  // '/', so anything reaching them is bearer-checked — including /internal/*.
  app.use(internalRouter);

  // Public + user routes
  app.use(authRouter);
  app.use(orgsRouter);
  app.use(serversRouter);
  app.use(agentsRouter);
  app.use(investigationsRouter);
  app.use(incidentsRouter);
  app.use(eventsRouter);
  app.use(metricsRouter);
  app.use(auditRouter);
  app.use(actionsRouter);
  app.use(policiesRouter);
  app.use(dbConnectionsRouter);
  app.use(insightsRouter);
  app.use(settingsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
