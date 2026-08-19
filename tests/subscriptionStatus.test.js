import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';
import { getPlanByName, createTenant } from '../src/repositories/tenantRepository.js';
import { upsertSubscription } from '../src/repositories/subscriptionRepository.js';

describe('Stage 9: Dynamic Subscription Status & Plan Fallback Test Suite', () => {
  let server;
  let baseUrl;
  let freePlan;
  let proPlan;

  let activeProTenant;
  let activeProToken;

  let canceledProTenant;
  let canceledProToken;

  let pastDueProTenant;
  let pastDueProToken;

  let liveCancelTenant;
  let liveCancelToken;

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

    // 1. Active Pro Tenant
    activeProTenant = await createTenant({
      name: 'Active Pro Tenant',
      email: `sub_active_pro_${testRunId}@example.com`,
      passwordHash,
      planId: proPlan.id,
    });
    await upsertSubscription(activeProTenant.id, `sub_act_${testRunId}`, 'active');
    activeProToken = jwt.sign({ tenantId: activeProTenant.id, email: activeProTenant.email }, secret, { expiresIn: '1d' });

    // 2. Canceled Pro Tenant (plan_id points to Pro, but subscription status is 'canceled')
    canceledProTenant = await createTenant({
      name: 'Canceled Pro Tenant',
      email: `sub_canceled_pro_${testRunId}@example.com`,
      passwordHash,
      planId: proPlan.id,
    });
    await upsertSubscription(canceledProTenant.id, `sub_canc_${testRunId}`, 'canceled');
    canceledProToken = jwt.sign({ tenantId: canceledProTenant.id, email: canceledProTenant.email }, secret, { expiresIn: '1d' });

    // 3. Past Due Pro Tenant (plan_id points to Pro, but subscription status is 'past_due')
    pastDueProTenant = await createTenant({
      name: 'Past Due Pro Tenant',
      email: `sub_pastdue_pro_${testRunId}@example.com`,
      passwordHash,
      planId: proPlan.id,
    });
    await upsertSubscription(pastDueProTenant.id, `sub_pd_${testRunId}`, 'past_due');
    pastDueProToken = jwt.sign({ tenantId: pastDueProTenant.id, email: pastDueProTenant.email }, secret, { expiresIn: '1d' });

    // 4. Live Cancel Tenant
    liveCancelTenant = await createTenant({
      name: 'Live Cancel Tenant',
      email: `sub_live_cancel_${testRunId}@example.com`,
      passwordHash,
      planId: proPlan.id,
    });
    await upsertSubscription(liveCancelTenant.id, `sub_live_${testRunId}`, 'active');
    liveCancelToken = jwt.sign({ tenantId: liveCancelTenant.id, email: liveCancelTenant.email }, secret, { expiresIn: '1d' });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    const tenantIds = [
      activeProTenant?.id,
      canceledProTenant?.id,
      pastDueProTenant?.id,
      liveCancelTenant?.id,
    ].filter(Boolean);

    if (tenantIds.length > 0) {
      await pool.query('DELETE FROM usage_events WHERE tenant_id = ANY($1)', [tenantIds]);
      await pool.query('DELETE FROM subscriptions WHERE tenant_id = ANY($1)', [tenantIds]);
      await pool.query('DELETE FROM tenants WHERE id = ANY($1)', [tenantIds]);
    }
    await pool.end();
  });

  test('1. A tenant with an active Pro subscription gets Pro limits (10,000 api_calls) in /usage', async () => {
    const res = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${activeProToken}` },
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.plan, 'pro');
    assert.strictEqual(data.subscription_status, 'active');
    assert.strictEqual(data.api_calls.limit, 10000);
    assert.strictEqual(data.ai_tokens.limit, 1000000);
  });

  test('2. A tenant with a canceled subscription falls back to Free limits even if plan_id points to Pro', async () => {
    const res = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${canceledProToken}` },
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.plan, 'free', 'Effective plan must fall back to free');
    assert.strictEqual(data.subscription_status, 'canceled');
    assert.strictEqual(data.api_calls.limit, 1000, 'Must enforce Free tier API limit (1,000)');
    assert.strictEqual(data.ai_tokens.limit, 100000, 'Must enforce Free tier Token limit (100,000)');
  });

  test('3. A tenant with past_due subscription status also falls back to Free limits', async () => {
    const res = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${pastDueProToken}` },
    });

    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.plan, 'free', 'Effective plan must fall back to free');
    assert.strictEqual(data.subscription_status, 'past_due');
    assert.strictEqual(data.api_calls.limit, 1000);
    assert.strictEqual(data.ai_tokens.limit, 100000);
  });

  test('4. POST /subscription/cancel updates status to canceled and immediately reverts limits in /usage', async () => {
    // 1. Verify initially active Pro
    const usageBeforeRes = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${liveCancelToken}` },
    });
    const usageBefore = await usageBeforeRes.json();
    assert.strictEqual(usageBefore.plan, 'pro');
    assert.strictEqual(usageBefore.api_calls.limit, 10000);
    assert.strictEqual(usageBefore.subscription_status, 'active');

    // 2. Cancel subscription
    const cancelRes = await fetch(`${baseUrl}/subscription/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${liveCancelToken}` },
    });
    assert.strictEqual(cancelRes.status, 200);
    const cancelData = await cancelRes.json();
    assert.strictEqual(cancelData.status, 'canceled');

    // 3. Verify /usage immediately falls back to Free limits
    const usageAfterRes = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${liveCancelToken}` },
    });
    const usageAfter = await usageAfterRes.json();
    assert.strictEqual(usageAfter.plan, 'free', 'Plan must revert to free');
    assert.strictEqual(usageAfter.subscription_status, 'canceled');
    assert.strictEqual(usageAfter.api_calls.limit, 1000);
    assert.strictEqual(usageAfter.ai_tokens.limit, 100000);
  });

  test('5. Quota check on /generate strictly enforces Free quota limits for canceled Pro tenants', async () => {
    // Seed canceled tenant with 1,000 API calls (which hits the Free limit of 1,000)
    await pool.query(
      "INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key, created_at) VALUES ($1, 'api_call', 1000, $2, NOW())",
      [canceledProTenant.id, `seed_canceled_${testRunId}`]
    );

    // Call /generate -> should be rejected with 402 upgrade_required because effective plan is Free
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${canceledProToken}`,
        'Idempotency-Key': `gen_canceled_${testRunId}`,
      },
      body: JSON.stringify({ token_count: 500 }),
    });

    assert.strictEqual(res.status, 402, 'Canceled subscription must be treated as Free tier and reject with 402');
    const data = await res.json();
    assert.strictEqual(data.error, 'upgrade_required');
    assert.strictEqual(data.used, 1000);
    assert.strictEqual(data.limit, 1000);
  });
});
