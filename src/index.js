import express from 'express';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import authRoutes from './routes/auth.js';
import billableActionRoutes from './routes/billableAction.js';
import usageRoutes from './routes/usage.js';
import checkoutRoutes from './routes/checkout.js';
import mockCompleteRoutes from './routes/mockComplete.js';
import cancelSubscriptionRoutes from './routes/cancelSubscription.js';
import webhookRoutes from './routes/webhooks.js';
import { authenticateTenant } from './middleware/auth.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================================================
// CRITICAL GOTCHA ON WEBHOOK BODY PARSING:
// Signature verification requires the EXACT raw body bytes that were signed.
// Express's global JSON middleware parses and re-serializes the body, mutating
// whitespace and key ordering, which breaks cryptographic HMAC verification.
// The webhook route MUST use express.raw({ type: 'application/json' }) mounted
// BEFORE the global express.json() middleware, and strictly for this route only.
// ============================================================================
app.use('/webhooks', express.raw({ type: 'application/json' }), webhookRoutes);
app.use('/api/webhooks', express.raw({ type: 'application/json' }), webhookRoutes);

// Standard JSON middleware for all standard API endpoints
app.use(express.json());

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Mount authentication routes
app.use('/auth', authRoutes);

// Mount billable action routes (POST /generate and POST /api/action/generate)
app.use('/', billableActionRoutes);
app.use('/api/action', billableActionRoutes);

// Mount usage routes (GET /usage and GET /api/usage)
app.use('/', usageRoutes);
app.use('/api', usageRoutes);

// Mount mock checkout and payment completion routes
app.use('/checkout', checkoutRoutes);
app.use('/checkout', mockCompleteRoutes);

// Mount subscription management routes
app.use('/subscription', cancelSubscriptionRoutes);
app.use('/api/subscription', cancelSubscriptionRoutes);

// Protected placeholder route to demonstrate tenant isolation & auth middleware
app.get('/api/protected/tenant-data', authenticateTenant, (req, res) => {
  res.json({
    message: 'Access granted to protected tenant resource',
    tenantId: req.tenantId,
    tenant: {
      id: req.tenant.id,
      name: req.tenant.name,
      email: req.tenant.email,
      plan_name: req.tenant.plan_name,
      api_call_limit: req.tenant.api_call_limit,
      token_limit: req.tenant.token_limit,
    },
  });
});

// Fallback 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Start server only when executed directly as entrypoint
let server;
const isDirectExecution = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectExecution && process.env.NODE_ENV !== 'test') {
  server = app.listen(PORT, () => {
    console.log(`🚀 SaaS Billing Engine running on http://localhost:${PORT}`);
  });
}

export { app, server };
export default app;
