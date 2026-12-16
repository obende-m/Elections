import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import authRoutes from './modules/auth/auth.routes';
import orgRoutes from './modules/organizations/org.routes';
import platformRoutes from './modules/platform/platform.routes';
import registrationRoutes from './modules/registration/registration.routes';
import { publicInvitationsRouter } from './modules/organizations/invitations.routes';
import { webhookRouter } from './modules/distribution/distribution.routes';
import { startDistributionWorker } from './modules/distribution/distribution.worker';
import { voterPublicRouter } from './modules/voters/voter.routes';
import { votingPublicRouter } from './modules/voting/voting.routes';
import { errorHandler } from './middleware/errorHandler';
import { prisma } from './lib/prisma';
import { assertProductionConfig } from './lib/productionConfig';

dotenv.config();
assertProductionConfig();

const app = express();
const port = process.env.PORT || 3001;

app.set('trust proxy', 1);
app.use(helmet());

// CORS setup matching Vercel/Vite client host
app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:5173',
  credentials: true,
}));

app.use(
  express.json({
    limit: '100kb',
    // Signed webhooks are verified over the exact bytes received, so those routes keep them.
    verify: (req, _res, buf) => {
      if (req.url?.startsWith('/api/webhooks/')) (req as express.Request).rawBody = Buffer.from(buf);
    },
  })
);

// Never let a browser/proxy cache API responses: ballots, results and exports are per-request data.
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(cookieParser());

// API health endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'HEALTHY', timestamp: new Date().toISOString() });
});

// Readiness: also proves the database connection works (use for external uptime monitoring, not Render's health check).
// It also checks that the connection can switch to the tenant role (layer L6): without that, every
// organisation route would fail, so a misconfigured database user shows up here at deploy time.
app.get('/api/health/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return res.status(503).json({ status: 'DATABASE_UNAVAILABLE', timestamp: new Date().toISOString() });
  }
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('role', 'platform_app', true)`;
    });
  } catch {
    console.error('[Health] the database user cannot switch to platform_app; see docs/TENANT_SECURITY.md (L6).');
    return res.status(503).json({ status: 'TENANT_ROLE_UNAVAILABLE', timestamp: new Date().toISOString() });
  }
  res.json({ status: 'READY', timestamp: new Date().toISOString() });
});

// Register Module Routes
app.use('/api/auth', authRoutes);
// Public voter flow: the personal voting token identifies the election (and so the organisation).
app.use('/api/voters', voterPublicRouter);
app.use('/api/voting', votingPublicRouter);
// Every organisation's data lives under its own prefix; see modules/organizations/org.routes.ts.
app.use('/api/orgs', orgRoutes);
// Platform administration: organisations, never their election data.
app.use('/api/platform', platformRoutes);
// Public, unauthenticated: organisation self-registration (always PENDING_APPROVAL).
// Public, unauthenticated: accepting an emailed member invitation (the secret is in the body).
app.use('/api/public/invitations', publicInvitationsRouter);
app.use('/api/public', registrationRoutes);
// Provider callbacks (signature-verified, public).
app.use('/api/webhooks', webhookRouter);

// Unknown API paths get a JSON 404 rather than Express's HTML page.
app.use('/api', (_req, res) => {
  res.status(404).json({ status: 'error', statusCode: 404, message: 'Not found' });
});

// Error Handling Middleware
app.use(errorHandler);

if (process.env.NODE_ENV !== 'test') {
  const server = app.listen(port, () => {
    console.log(`[Server]: Security protocol listening on port ${port}`);
  });
  // Longer than the hosting proxy keeps idle connections: otherwise it can reuse one just as Node closes it,
  // and the visitor sees a random 502.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  // Sends queued voting links in the background (D-008). Tests drive the queue explicitly instead.
  startDistributionWorker();
}

process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason);
});

export default app;
