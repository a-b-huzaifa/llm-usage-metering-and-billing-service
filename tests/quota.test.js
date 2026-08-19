import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';
import { getPlanByName, createTenant } from '../src/repositories/tenantRepository.js';
import jwt from 'jsonwebtoken';

describe('Stage 4: Quota Enforcement & Boundary Test Suite (Probe 2 Evidence)', () => {
  let server;
  let baseUrl;
  let freePlan;
  let proPlan;

  let freeTenant;
  let freeTenantToken;

  let proTenant;
  let proTenantToken;

  const testRunId = Date.now();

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
    const secret = process.env.JWT_SECRET || 'fallback_secret_key';

    // 1. Create dedicated Free test tenant
    freeTenant = await createTenant({
      name: 'Quota Free Test Tenant',
      email: `quota_free_${testRunId}@example.com`,
      passwordHash,
      planId: freePlan.id,
    });
    freeTenantToken = jwt.sign({ tenantId: freeTenant.id, email: freeTenant.email }, secret, { expiresIn: '1d' });

    // 2. Create dedicated Pro test tenant
    proTenant = await createTenant({
      name: 'Quota Pro Test Tenant',
      email: `quota_pro_${testRunId}@example.com`,
      passwordHash,
      planId: proPlan.id,
    });
    proTenantToken = jwt.sign({ tenantId: proTenant.id, email: proTenant.email }, secret, { expiresIn: '1d' });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Cleanup test data
    await pool.query("DELETE FROM usage_events WHERE tenant_id IN ($1, $2)", [freeTenant.id, proTenant.id]);
    await pool.query("DELETE FROM tenants WHERE id IN ($1, $2)", [freeTenant.id, proTenant.id]);
    await pool.end();
  });

  test('1. Free Tenant with usage well below limit: 200 OK and usage event recorded', async () => {
    const key = `quota_test_well_below_${testRunId}`;
    const tokenCount = 1000;

    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${freeTenantToken}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ token_count: tokenCount }),
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 for usage well below limit');
    const body = await res.json();
    assert.strictEqual(body.result, 'generated');
    assert.strictEqual(body.tokens_used, tokenCount);
    assert.strictEqual(body.duplicate, false);

    // Verify row was recorded
    const dbRes = await pool.query("SELECT * FROM usage_events WHERE tenant_id = $1 AND idempotency_key = $2", [
      freeTenant.id,
      `${key}:api`,
    ]);
    assert.strictEqual(dbRes.rows.length, 1, 'Expected api_call event row in database');
  });

  test('2. Free Tenant at exactly (limit - 1) API calls: 200 OK and usage recorded', async () => {
    // Free plan api_call_limit is 1000.
    // Let's seed usage so current used api_calls is exactly 999 (limit - 1).
    await pool.query("DELETE FROM usage_events WHERE tenant_id = $1", [freeTenant.id]);
    await pool.query(
      "INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key, created_at) VALUES ($1, $2, $3, $4, NOW())",
      [freeTenant.id, 'api_call', 999, `seed_free_999_${testRunId}`]
    );

    const key = `quota_test_at_boundary_999_${testRunId}`;
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${freeTenantToken}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ token_count: 500 }),
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 when consuming final 1000th unit (999 + 1 = 1000 <= 1000)');
    const body = await res.json();
    assert.strictEqual(body.result, 'generated');
    assert.strictEqual(body.duplicate, false);

    // Total usage is now exactly 1000
    const totalUsageRes = await pool.query(
      "SELECT SUM(quantity) as total FROM usage_events WHERE tenant_id = $1 AND event_type = 'api_call'",
      [freeTenant.id]
    );
    assert.strictEqual(parseInt(totalUsageRes.rows[0].total, 10), 1000);
  });

  test('3. Free Tenant at exactly the limit (1000/1000): Rejects with HTTP 402, no new row created', async () => {
    // Current usage is at 1000/1000. Next request attempts +1 api_call -> 1001 > 1000.
    const countBeforeRes = await pool.query("SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1", [freeTenant.id]);
    const rowCountBefore = parseInt(countBeforeRes.rows[0].count, 10);

    const key = `quota_test_at_limit_reject_${testRunId}`;
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${freeTenantToken}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ token_count: 500 }),
    });

    assert.strictEqual(res.status, 402, 'Expected HTTP 402 Payment Required for Free tenant at quota limit');
    const body = await res.json();
    assert.strictEqual(body.error, 'upgrade_required');
    assert.match(body.message, /Upgrade to Pro to continue/i);
    assert.strictEqual(body.used, 1000);
    assert.strictEqual(body.limit, 1000);

    // Direct DB check: NO new rows created
    const countAfterRes = await pool.query("SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1", [freeTenant.id]);
    const rowCountAfter = parseInt(countAfterRes.rows[0].count, 10);
    assert.strictEqual(rowCountAfter, rowCountBefore, 'CRITICAL: No usage_events row must be created on quota rejection');
  });

  test('4. Free Tenant one over the limit: Same rejection (402), no new row created', async () => {
    const countBeforeRes = await pool.query("SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1", [freeTenant.id]);
    const rowCountBefore = parseInt(countBeforeRes.rows[0].count, 10);

    const key = `quota_test_over_limit_${testRunId}`;
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${freeTenantToken}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ token_count: 1000 }),
    });

    assert.strictEqual(res.status, 402);
    const body = await res.json();
    assert.strictEqual(body.error, 'upgrade_required');
    assert.strictEqual(body.used, 1000);
    assert.strictEqual(body.limit, 1000);

    const countAfterRes = await pool.query("SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1", [freeTenant.id]);
    const rowCountAfter = parseInt(countAfterRes.rows[0].count, 10);
    assert.strictEqual(rowCountAfter, rowCountBefore, 'No row created on rejection');
  });

  test('5. Pro Tenant at quota limit: Rejects with HTTP 429 Too Many Requests, no new row created', async () => {
    // Pro limit: 10,000 api calls. Seed Pro tenant at 10,000 api calls.
    await pool.query(
      "INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key, created_at) VALUES ($1, $2, $3, $4, NOW())",
      [proTenant.id, 'api_call', 10000, `seed_pro_10000_${testRunId}`]
    );

    const countBeforeRes = await pool.query("SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1", [proTenant.id]);
    const rowCountBefore = parseInt(countBeforeRes.rows[0].count, 10);

    const key = `quota_pro_exceeded_${testRunId}`;
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${proTenantToken}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ token_count: 500 }),
    });

    assert.strictEqual(res.status, 429, 'Expected HTTP 429 Too Many Requests for Pro tenant at quota limit');
    const body = await res.json();
    assert.strictEqual(body.error, 'quota_exceeded');
    assert.match(body.message, /Monthly quota exceeded/i);
    assert.strictEqual(body.used, 10000);
    assert.strictEqual(body.limit, 10000);
    assert.strictEqual(body.remaining, 0);
    assert.ok(body.retry_after, 'Expected retry_after in response');

    // Direct DB check: NO new rows created
    const countAfterRes = await pool.query("SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1", [proTenant.id]);
    const rowCountAfter = parseInt(countAfterRes.rows[0].count, 10);
    assert.strictEqual(rowCountAfter, rowCountBefore, 'CRITICAL: No usage_events row created on 429 rejection');
  });

  test('6. Token limit boundary: Token exhaustion also triggers quota rejection', async () => {
    // Create fresh tenant for token limit test
    const tokenTenant = await createTenant({
      name: 'Token Limit Test Tenant',
      email: `token_limit_${testRunId}@example.com`,
      passwordHash: await bcrypt.hash('Password123!', 10),
      planId: freePlan.id,
    });
    const secret = process.env.JWT_SECRET || 'fallback_secret_key';
    const token = jwt.sign({ tenantId: tokenTenant.id, email: tokenTenant.email }, secret, { expiresIn: '1d' });

    // Seed 99,500 tokens (Free limit = 100,000)
    await pool.query(
      "INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key, created_at) VALUES ($1, $2, $3, $4, NOW())",
      [tokenTenant.id, 'ai_tokens', 99500, `seed_token_99500_${testRunId}`]
    );

    // Attempting 1000 tokens (99500 + 1000 = 100500 > 100000)
    const key = `quota_tokens_over_${testRunId}`;
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ token_count: 1000 }),
    });

    assert.strictEqual(res.status, 402, 'Expected 402 when token limit exceeded');
    const body = await res.json();
    assert.strictEqual(body.error, 'upgrade_required');
    assert.strictEqual(body.used, 99500);
    assert.strictEqual(body.limit, 100000);

    // Clean up
    await pool.query("DELETE FROM usage_events WHERE tenant_id = $1", [tokenTenant.id]);
    await pool.query("DELETE FROM tenants WHERE id = $1", [tokenTenant.id]);
  });
});
