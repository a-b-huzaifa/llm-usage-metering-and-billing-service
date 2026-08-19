import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';
import { getPlanByName, createTenant } from '../src/repositories/tenantRepository.js';
import {
  generateSignedEvent,
  computeHmacSignature,
  getCheckoutSession,
} from '../src/services/mockPaymentService.js';

describe('Stage 7: Mock Checkout & Signed Event Generator Test Suite', () => {
  let server;
  let baseUrl;
  let testTenant;
  let authToken;
  const testRunId = Date.now();
  const secret = process.env.JWT_SECRET || 'fallback_secret_key';
  const webhookSecret = 'test_mock_webhook_secret_key_123';

  before(async () => {
    // Start server on ephemeral port for testing
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    const freePlan = await getPlanByName('free');
    const passwordHash = await bcrypt.hash('Password123!', 10);

    // Create dedicated isolated tenant for mock payment tests
    testTenant = await createTenant({
      name: 'Mock Payment Test Tenant',
      email: `mock_pay_${testRunId}@example.com`,
      passwordHash,
      planId: freePlan.id,
    });
    authToken = jwt.sign({ tenantId: testTenant.id, email: testTenant.email }, secret, { expiresIn: '1d' });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (testTenant) {
      await pool.query('DELETE FROM subscriptions WHERE tenant_id = $1', [testTenant.id]);
      await pool.query('DELETE FROM tenants WHERE id = $1', [testTenant.id]);
    }
    await pool.end();
  });

  test('1. POST /checkout/create-session creates a mock session and returns session_id', async () => {
    const res = await fetch(`${baseUrl}/checkout/create-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 on checkout session creation');
    const data = await res.json();
    assert.ok(data.session_id, 'Expected session_id in response');
    assert.match(data.message, /Mock checkout session created/i);

    // Verify session stored in memory
    const session = getCheckoutSession(data.session_id);
    assert.ok(session, 'Expected session to exist in storage');
    assert.strictEqual(session.tenant_id, testTenant.id);
    assert.strictEqual(session.plan, 'pro');
    assert.strictEqual(session.status, 'pending_payment');
  });

  test('2. generateSignedEvent produces signature that changes if payload changes even by one character', () => {
    const basePayload = { tenant_id: 'tenant-123', plan: 'pro', amount: 2900 };
    const modifiedPayload = { tenant_id: 'tenant-123', plan: 'pro', amount: 2901 }; // 1 character difference

    const fixedOptions = { id: 'evt_fixed_test_1', created: 1700000000000 };

    const signed1 = generateSignedEvent('checkout.session.completed', basePayload, webhookSecret, fixedOptions);
    const signed2 = generateSignedEvent('checkout.session.completed', modifiedPayload, webhookSecret, fixedOptions);

    assert.ok(signed1.signature, 'Expected valid signature 1');
    assert.ok(signed2.signature, 'Expected valid signature 2');
    assert.notStrictEqual(
      signed1.signature,
      signed2.signature,
      'Signatures must differ when payload changes by even 1 character'
    );
  });

  test('3. Deterministic HMAC Signature: Identical payload and secret produce identical signatures', () => {
    const payload = { tenant_id: 'tenant-abc-xyz', plan: 'pro', session_id: 'sess_12345' };
    const fixedOptions = { id: 'evt_fixed_deterministic_1', created: 1700000000000 };

    const run1 = generateSignedEvent('checkout.session.completed', payload, webhookSecret, fixedOptions);
    const run2 = generateSignedEvent('checkout.session.completed', payload, webhookSecret, fixedOptions);

    assert.strictEqual(run1.rawBody, run2.rawBody, 'Raw bodies must be identical');
    assert.strictEqual(run1.signature, run2.signature, 'Signatures must be deterministic and identical');

    // Also verify directly with computeHmacSignature
    const manualHmac = computeHmacSignature(run1.rawBody, webhookSecret);
    assert.strictEqual(run1.signature, manualHmac);
  });

  test('4. POST /checkout/:session_id/complete marks session completed and simulates webhook dispatch', async () => {
    // 1. Create session first
    const createRes = await fetch(`${baseUrl}/checkout/create-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
    });
    const { session_id } = await createRes.json();

    // 2. Complete payment
    const completeRes = await fetch(`${baseUrl}/checkout/${session_id}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
    });

    assert.strictEqual(completeRes.status, 200);
    const completeData = await completeRes.json();
    assert.strictEqual(completeData.status, 'payment_simulated');
    assert.strictEqual(completeData.webhook_dispatched, true);

    // Verify session status updated
    const session = getCheckoutSession(session_id);
    assert.strictEqual(session.status, 'completed');
  });

  test('5. POST /checkout/:session_id/complete returns 404 for non-existent session', async () => {
    const res = await fetch(`${baseUrl}/checkout/non-existent-session-id/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
    });

    assert.strictEqual(res.status, 404);
    const data = await res.json();
    assert.match(data.error, /not found/i);
  });
});
