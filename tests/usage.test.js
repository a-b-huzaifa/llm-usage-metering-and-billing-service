import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';
import { getPlanByName, createTenant } from '../src/repositories/tenantRepository.js';

describe('Stage 6: GET /usage Endpoint Test Suite', () => {
  let server;
  let baseUrl;
  let freePlan;
  let proPlan;

  let freshTenant;
  let freshTenantToken;

  let freeDemoTenant;
  let freeDemoTenantToken;

  let overLimitTenant;
  let overLimitTenantToken;

  const testRunId = Date.now();
  const secret = process.env.JWT_SECRET || 'fallback_secret_key';

  before(async () => {
    // Start server on ephemeral port for testing
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    freePlan = await getPlanByName('free');
    proPlan = await getPlanByName('pro');
    const passwordHash = await bcrypt.hash('Password123!', 10);

    // 1. Fresh Tenant (0 usage)
    freshTenant = await createTenant({
      name: 'Fresh Zero Usage Tenant',
      email: `fresh_usage_${testRunId}@example.com`,
      passwordHash,
      planId: freePlan.id,
    });
    freshTenantToken = jwt.sign({ tenantId: freshTenant.id, email: freshTenant.email }, secret, { expiresIn: '1d' });

    // 2. Demo Free Tenant with seeded near-quota usage (950 api_calls, 95,000 ai_tokens)
    const demoRes = await pool.query("SELECT id, email FROM tenants WHERE email = 'free-tenant@example.com'");
    if (demoRes.rows.length > 0) {
      freeDemoTenant = demoRes.rows[0];
      freeDemoTenantToken = jwt.sign({ tenantId: freeDemoTenant.id, email: freeDemoTenant.email }, secret, { expiresIn: '1d' });
    }

    // 3. Over-limit Tenant (exceeded plan limits)
    overLimitTenant = await createTenant({
      name: 'Over Limit Tenant',
      email: `over_limit_${testRunId}@example.com`,
      passwordHash,
      planId: freePlan.id,
    });
    overLimitTenantToken = jwt.sign({ tenantId: overLimitTenant.id, email: overLimitTenant.email }, secret, { expiresIn: '1d' });

    // Insert 1,200 api calls and 150,000 tokens for over-limit tenant (limits: 1000 & 100,000)
    await pool.query(
      "INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key, created_at) VALUES ($1, 'api_call', 1200, $2, NOW()), ($1, 'ai_tokens', 150000, $3, NOW())",
      [overLimitTenant.id, `over_api_${testRunId}`, `over_tokens_${testRunId}`]
    );
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Clean up created test tenants
    await pool.query("DELETE FROM usage_events WHERE tenant_id IN ($1, $2)", [freshTenant.id, overLimitTenant.id]);
    await pool.query("DELETE FROM tenants WHERE id IN ($1, $2)", [freshTenant.id, overLimitTenant.id]);
    await pool.end();
  });

  test('1. GET /usage without token returns HTTP 401 Unauthorized', async () => {
    const res = await fetch(`${baseUrl}/usage`);
    assert.strictEqual(res.status, 401);
    const data = await res.json();
    assert.match(data.error, /Missing Authorization header/i);
  });

  test('2. GET /usage for a fresh tenant returns zeros with correct plan limits', async () => {
    const res = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${freshTenantToken}` },
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();

    const now = new Date();
    assert.strictEqual(data.period.year, now.getUTCFullYear());
    assert.strictEqual(data.period.month, now.getUTCMonth() + 1);

    // API calls: 0 used, 1000 limit, 1000 remaining, 0 cost
    assert.strictEqual(data.api_calls.used, 0);
    assert.strictEqual(data.api_calls.limit, 1000);
    assert.strictEqual(data.api_calls.remaining, 1000);
    assert.strictEqual(data.api_calls.cost_cents, 0);
    assert.strictEqual(Number.isInteger(data.api_calls.cost_cents), true);

    // AI tokens: 0 used, 100000 limit, 100000 remaining, 0 cost
    assert.strictEqual(data.ai_tokens.used, 0);
    assert.strictEqual(data.ai_tokens.limit, 100000);
    assert.strictEqual(data.ai_tokens.remaining, 100000);
    assert.strictEqual(data.ai_tokens.cost_cents, 0);
    assert.strictEqual(Number.isInteger(data.ai_tokens.cost_cents), true);

    assert.strictEqual(data.total_cost_cents, 0);
    assert.strictEqual(data.plan, 'free');
  });

  test('3. GET /usage for seeded Free tenant returns correct used/remaining/cost values matching costService', async () => {
    if (!freeDemoTenantToken) return;

    const res = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${freeDemoTenantToken}` },
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();

    // Free demo tenant seeded with 950 api_calls and 95,000 ai_tokens
    // Limits: 1000 api_calls, 100,000 tokens
    assert.strictEqual(data.api_calls.used, 950);
    assert.strictEqual(data.api_calls.limit, 1000);
    assert.strictEqual(data.api_calls.remaining, 50); // 1000 - 950 = 50
    // Cost for 950 API calls @ 1 cent/call = 950 cents
    assert.strictEqual(data.api_calls.cost_cents, 950);

    assert.strictEqual(data.ai_tokens.used, 95000);
    assert.strictEqual(data.ai_tokens.limit, 100000);
    assert.strictEqual(data.ai_tokens.remaining, 5000); // 100,000 - 95,000 = 5000
    // Cost for 95,000 tokens @ 2 cents/1k = (95,000 * 2) / 1000 = 190 cents
    assert.strictEqual(data.ai_tokens.cost_cents, 190);

    // Total Cost: 950 + 190 = 1140 integer cents
    assert.strictEqual(data.total_cost_cents, 1140);
    assert.strictEqual(data.plan, 'free');
  });

  test('4. remaining never goes below 0 even when tenant has exceeded limits', async () => {
    const res = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${overLimitTenantToken}` },
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();

    // 1200 used against 1000 limit -> remaining must clamp to 0
    assert.strictEqual(data.api_calls.used, 1200);
    assert.strictEqual(data.api_calls.limit, 1000);
    assert.strictEqual(data.api_calls.remaining, 0, 'remaining must clamp to 0 and never be negative');

    // 150,000 tokens used against 100,000 limit -> remaining must clamp to 0
    assert.strictEqual(data.ai_tokens.used, 150000);
    assert.strictEqual(data.ai_tokens.limit, 100000);
    assert.strictEqual(data.ai_tokens.remaining, 0, 'remaining must clamp to 0 and never be negative');

    assert.strictEqual(data.api_calls.cost_cents, 1200);
    assert.strictEqual(data.ai_tokens.cost_cents, 300); // (150,000 * 2)/1000 = 300 cents
    assert.strictEqual(data.total_cost_cents, 1500);
  });
});
