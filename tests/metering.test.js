import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';

describe('Stage 3: Idempotent Usage Metering Test Suite (Probe 1 Evidence)', () => {
  let server;
  let baseUrl;
  let authToken;
  let tenantId;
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

    // Login as the Pro demo tenant to acquire a valid JWT token
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'pro-tenant@example.com',
        password: 'Password123!',
      }),
    });
    assert.strictEqual(loginRes.status, 200, 'Expected successful login for demo tenant');
    const loginData = await loginRes.json();
    authToken = loginData.token;
    tenantId = loginData.tenant.id;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Clean up all usage events generated during this test run
    await pool.query("DELETE FROM usage_events WHERE idempotency_key LIKE 'meter_test_%'");
    await pool.end();
  });

  test('1. Missing Idempotency-Key header returns HTTP 400 with clear error message', async () => {
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ token_count: 500 }),
    });

    assert.strictEqual(res.status, 400, 'Expected HTTP 400 Bad Request when Idempotency-Key header is missing');
    const body = await res.json();
    assert.match(body.error, /Missing required 'Idempotency-Key' header/i);
  });

  test('2. POST /generate creates exactly one usage_events row per event type on first call', async () => {
    const idempotencyKey = `meter_test_key_first_${testRunId}`;
    const tokenCount = 1500;

    // Direct DB count before request
    const countBeforeRes = await pool.query(
      "SELECT COUNT(*) FROM usage_events WHERE idempotency_key LIKE $1",
      [`${idempotencyKey}%`]
    );
    assert.strictEqual(parseInt(countBeforeRes.rows[0].count, 10), 0);

    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ token_count: tokenCount }),
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 OK on initial generation');
    const body = await res.json();
    assert.strictEqual(body.result, 'generated');
    assert.strictEqual(body.tokens_used, tokenCount);
    assert.strictEqual(body.duplicate, false, 'Expected duplicate: false on fresh request');

    // Direct DB verification: check exactly 2 rows (1 api_call, 1 ai_tokens)
    const dbEventsRes = await pool.query(
      "SELECT event_type, quantity, idempotency_key FROM usage_events WHERE idempotency_key LIKE $1 ORDER BY event_type ASC",
      [`${idempotencyKey}%`]
    );

    assert.strictEqual(dbEventsRes.rows.length, 2, 'Expected exactly two rows inserted');
    const apiCallRow = dbEventsRes.rows.find((r) => r.event_type === 'api_call');
    const aiTokensRow = dbEventsRes.rows.find((r) => r.event_type === 'ai_tokens');

    assert.ok(apiCallRow, 'Expected api_call event row to exist in database');
    assert.strictEqual(apiCallRow.quantity, 1, 'Expected api_call quantity to be 1');
    assert.strictEqual(apiCallRow.idempotency_key, `${idempotencyKey}:api`);

    assert.ok(aiTokensRow, 'Expected ai_tokens event row to exist in database');
    assert.strictEqual(aiTokensRow.quantity, tokenCount, 'Expected ai_tokens quantity to match token_count');
    assert.strictEqual(aiTokensRow.idempotency_key, `${idempotencyKey}:tokens`);
  });

  test('3. Retrying POST /generate with the SAME Idempotency-Key creates NO new rows and returns duplicate: true', async () => {
    const idempotencyKey = `meter_test_key_first_${testRunId}`; // Re-using same key from Test 2

    // Get count before retry
    const countBeforeRetry = await pool.query(
      "SELECT COUNT(*) FROM usage_events WHERE idempotency_key LIKE $1",
      [`${idempotencyKey}%`]
    );
    const initialRowCount = parseInt(countBeforeRetry.rows[0].count, 10);
    assert.strictEqual(initialRowCount, 2, 'Precondition: exactly 2 rows exist before retry');

    // Make the retry call with identical Idempotency-Key
    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ token_count: 1500 }),
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 OK on idempotent retry');
    const body = await res.json();
    assert.strictEqual(body.result, 'generated');
    assert.strictEqual(body.tokens_used, 1500);
    assert.strictEqual(body.duplicate, true, 'Expected duplicate: true on repeated request');

    // Direct DB verification: row count MUST NOT change
    const countAfterRetry = await pool.query(
      "SELECT COUNT(*) FROM usage_events WHERE idempotency_key LIKE $1",
      [`${idempotencyKey}%`]
    );
    const finalRowCount = parseInt(countAfterRetry.rows[0].count, 10);
    assert.strictEqual(
      finalRowCount,
      initialRowCount,
      'CRITICAL: No new rows must be created on duplicate idempotency key'
    );
  });

  test('4. POST /generate with a DIFFERENT Idempotency-Key creates new rows and increases total count', async () => {
    const newIdempotencyKey = `meter_test_key_second_${testRunId}`;
    const tokenCount = 2500;

    const res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        'Idempotency-Key': newIdempotencyKey,
      },
      body: JSON.stringify({ token_count: tokenCount }),
    });

    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.duplicate, false, 'Expected duplicate: false for fresh key');
    assert.strictEqual(body.tokens_used, tokenCount);

    // Direct DB verification: exactly 2 rows for new key
    const dbEventsRes = await pool.query(
      "SELECT event_type, quantity FROM usage_events WHERE idempotency_key LIKE $1 ORDER BY event_type ASC",
      [`${newIdempotencyKey}%`]
    );
    assert.strictEqual(dbEventsRes.rows.length, 2, 'Expected 2 new rows for new idempotency key');
  });
});
