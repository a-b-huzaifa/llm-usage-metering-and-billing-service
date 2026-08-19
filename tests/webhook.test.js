import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';
import { getPlanByName, createTenant } from '../src/repositories/tenantRepository.js';
import { generateSignedEvent } from '../src/services/mockPaymentService.js';

describe('Stage 8: Webhook Receiver, Signature Verification & Plan Sync (Probe 4 Evidence)', () => {
  let server;
  let baseUrl;
  let freePlan;
  let proPlan;

  let testTenant;
  let authToken;

  const testRunId = Date.now();
  const secret = process.env.JWT_SECRET || 'fallback_secret_key';
  const webhookSecret = process.env.WEBHOOK_SECRET || 'default_mock_webhook_secret';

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

    // Create Free test tenant for webhook sync tests
    testTenant = await createTenant({
      name: 'Webhook Test Tenant',
      email: `webhook_test_${testRunId}@example.com`,
      passwordHash,
      planId: freePlan.id,
    });
    authToken = jwt.sign({ tenantId: testTenant.id, email: testTenant.email }, secret, { expiresIn: '1d' });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Clean up created tenant and associated records
    await pool.query("DELETE FROM subscriptions WHERE tenant_id = $1", [testTenant.id]);
    await pool.query("DELETE FROM webhook_events WHERE stripe_event_id LIKE 'evt_test_%'");
    await pool.query("DELETE FROM tenants WHERE id = $1", [testTenant.id]);
    await pool.end();
  });

  test('1. Valid signature + new event -> 200 processed, tenant plan flips to Pro in database', async () => {
    const eventId = `evt_test_valid_${testRunId}`;
    const payload = {
      tenant_id: testTenant.id,
      session_id: `sess_valid_${testRunId}`,
      plan: 'pro',
    };

    const { rawBody, signature } = generateSignedEvent(
      'checkout.session.completed',
      payload,
      webhookSecret,
      { id: eventId }
    );

    const res = await fetch(`${baseUrl}/webhooks/payment-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': signature,
      },
      body: rawBody,
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 on valid webhook');
    const data = await res.json();
    assert.strictEqual(data.status, 'processed');

    // Verify tenant plan in database flipped to Pro
    const tenantDb = await pool.query('SELECT plan_id FROM tenants WHERE id = $1', [testTenant.id]);
    assert.strictEqual(tenantDb.rows[0].plan_id, proPlan.id, 'Tenant plan_id must be updated to Pro');

    // Verify subscription created
    const subDb = await pool.query('SELECT * FROM subscriptions WHERE tenant_id = $1', [testTenant.id]);
    assert.strictEqual(subDb.rows.length, 1, 'Expected subscription record created in database');
    assert.strictEqual(subDb.rows[0].status, 'active');

    // Verify webhook event recorded
    const evtDb = await pool.query('SELECT * FROM webhook_events WHERE stripe_event_id = $1', [eventId]);
    assert.strictEqual(evtDb.rows.length, 1, 'Expected webhook event logged in database');
  });

  test('2. Invalid signature (tampered body) -> 400 invalid_signature, tenant plan remains unchanged', async () => {
    // Reset tenant back to Free plan first
    await pool.query('UPDATE tenants SET plan_id = $1 WHERE id = $2', [freePlan.id, testTenant.id]);

    const eventId = `evt_test_tampered_${testRunId}`;
    const originalPayload = {
      tenant_id: testTenant.id,
      session_id: `sess_orig_${testRunId}`,
      plan: 'pro',
    };

    const { rawBody, signature } = generateSignedEvent(
      'checkout.session.completed',
      originalPayload,
      webhookSecret,
      { id: eventId }
    );

    // Tamper with body: change 1 character
    const tamperedBody = rawBody.replace('pro', 'free');

    const res = await fetch(`${baseUrl}/webhooks/payment-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': signature,
      },
      body: tamperedBody,
    });

    assert.strictEqual(res.status, 400, 'Expected HTTP 400 Bad Request on signature mismatch');
    const data = await res.json();
    assert.strictEqual(data.error, 'invalid_signature');

    // Verify tenant plan remained Free (untouched)
    const tenantDb = await pool.query('SELECT plan_id FROM tenants WHERE id = $1', [testTenant.id]);
    assert.strictEqual(tenantDb.rows[0].plan_id, freePlan.id, 'Tenant plan must NOT be updated on signature failure');
  });

  test('3. Valid signature + duplicate event id -> 200 duplicate_ignored, plan not re-processed / no duplicate subscription', async () => {
    // 1. Send first event
    const eventId = `evt_test_dedup_${testRunId}`;
    const payload = {
      tenant_id: testTenant.id,
      session_id: `sess_dedup_${testRunId}`,
      plan: 'pro',
    };

    const { rawBody, signature } = generateSignedEvent(
      'checkout.session.completed',
      payload,
      webhookSecret,
      { id: eventId }
    );

    const firstRes = await fetch(`${baseUrl}/webhooks/payment-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': signature,
      },
      body: rawBody,
    });
    assert.strictEqual(firstRes.status, 200);
    const firstData = await firstRes.json();
    assert.strictEqual(firstData.status, 'processed');

    const subCountBefore = await pool.query('SELECT COUNT(*) FROM subscriptions WHERE tenant_id = $1', [testTenant.id]);
    const initialSubCount = parseInt(subCountBefore.rows[0].count, 10);

    // 2. Send identical event a second time (at-least-once delivery replay)
    const secondRes = await fetch(`${baseUrl}/webhooks/payment-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': signature,
      },
      body: rawBody,
    });

    assert.strictEqual(secondRes.status, 200, 'Expected HTTP 200 on duplicate webhook event');
    const secondData = await secondRes.json();
    assert.strictEqual(secondData.status, 'duplicate_ignored');

    // Verify subscription count did NOT increase
    const subCountAfter = await pool.query('SELECT COUNT(*) FROM subscriptions WHERE tenant_id = $1', [testTenant.id]);
    const finalSubCount = parseInt(subCountAfter.rows[0].count, 10);
    assert.strictEqual(finalSubCount, initialSubCount, 'No duplicate subscription rows should be created');
  });

  test('4. Full Local Loop: POST /checkout/create-session -> POST /checkout/:id/complete -> Webhook Sync -> GET /usage returns Pro limits', async () => {
    // 1. Create dedicated tenant on Free plan
    const loopTenant = await createTenant({
      name: 'Loop Test Tenant',
      email: `loop_test_${testRunId}@example.com`,
      passwordHash: await bcrypt.hash('Password123!', 10),
      planId: freePlan.id,
    });
    const loopToken = jwt.sign({ tenantId: loopTenant.id, email: loopTenant.email }, secret, { expiresIn: '1d' });

    // Verify initial usage shows Free limits (1000 api_calls)
    const initialUsageRes = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${loopToken}` },
    });
    const initialUsage = await initialUsageRes.json();
    assert.strictEqual(initialUsage.plan, 'free');
    assert.strictEqual(initialUsage.api_calls.limit, 1000);

    // 2. Create mock checkout session
    const createSessionRes = await fetch(`${baseUrl}/checkout/create-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loopToken}`,
      },
    });
    assert.strictEqual(createSessionRes.status, 200);
    const { session_id } = await createSessionRes.json();
    assert.ok(session_id);

    // 3. Complete checkout session (which triggers internal signed webhook dispatch)
    const completeRes = await fetch(`${baseUrl}/checkout/${session_id}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loopToken}`,
      },
    });
    assert.strictEqual(completeRes.status, 200);
    const completeData = await completeRes.json();
    assert.strictEqual(completeData.status, 'payment_simulated');
    assert.strictEqual(completeData.webhook_dispatched, true);

    // 4. Query GET /usage to verify plan upgraded to Pro (10,000 api_calls limit)
    const updatedUsageRes = await fetch(`${baseUrl}/usage`, {
      headers: { Authorization: `Bearer ${loopToken}` },
    });
    const updatedUsage = await updatedUsageRes.json();
    assert.strictEqual(updatedUsage.plan, 'pro', 'Plan must be synced to Pro');
    assert.strictEqual(updatedUsage.api_calls.limit, 10000, 'API call limit must be updated to Pro tier (10,000)');
    assert.strictEqual(updatedUsage.ai_tokens.limit, 1000000, 'Token limit must be updated to Pro tier (1,000,000)');

    // Cleanup
    await pool.query('DELETE FROM subscriptions WHERE tenant_id = $1', [loopTenant.id]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [loopTenant.id]);
  });
});
