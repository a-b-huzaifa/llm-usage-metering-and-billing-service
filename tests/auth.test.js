import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/index.js';
import { pool } from '../src/db.js';

describe('Auth & Tenant Isolation Test Suite', () => {
  let server;
  let baseUrl;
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
  });

  after(async () => {
    // Cleanup server and database connections
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Clean up created test tenants from database
    await pool.query("DELETE FROM tenants WHERE email LIKE 'test_%@example.com'");
    await pool.end();
  });

  test('1. POST /auth/register creates a new tenant assigned to the Free plan', async () => {
    const testEmail = `test_register_${testRunId}@example.com`;
    const res = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Register Test User',
        email: testEmail,
        password: 'SecurePassword123!',
      }),
    });

    assert.strictEqual(res.status, 201, 'Expected HTTP 201 Created');
    const data = await res.json();
    assert.ok(data.token, 'Expected JWT token in response');
    assert.strictEqual(data.tenant.email, testEmail);
    assert.strictEqual(data.tenant.plan_name, 'free', 'Expected new tenant to be on Free plan');
    assert.ok(data.tenant.id, 'Expected tenant ID in response');
  });

  test('2. POST /auth/login returns a valid JWT for correct credentials', async () => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'free-tenant@example.com',
        password: 'Password123!',
      }),
    });

    assert.strictEqual(res.status, 200, 'Expected HTTP 200 OK');
    const data = await res.json();
    assert.ok(data.token, 'Expected valid JWT token');
    assert.strictEqual(data.tenant.email, 'free-tenant@example.com');
    assert.strictEqual(data.tenant.plan_name, 'free');
  });

  test('3. POST /auth/login with wrong password returns 401 with generic error (never 500)', async () => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'free-tenant@example.com',
        password: 'WrongPassword999!',
      }),
    });

    assert.strictEqual(res.status, 401, 'Expected HTTP 401 Unauthorized');
    const data = await res.json();
    assert.strictEqual(data.error, 'Invalid credentials');
  });

  test('4. POST /auth/login with non-existent email returns 401 with generic error (no enumeration)', async () => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'nonexistent-user@example.com',
        password: 'AnyPassword123!',
      }),
    });

    assert.strictEqual(res.status, 401, 'Expected HTTP 401 Unauthorized');
    const data = await res.json();
    assert.strictEqual(data.error, 'Invalid credentials');
  });

  test('5. Accessing protected route without Authorization header returns 401', async () => {
    const res = await fetch(`${baseUrl}/api/protected/tenant-data`);
    assert.strictEqual(res.status, 401, 'Expected HTTP 401 Unauthorized');
    const data = await res.json();
    assert.match(data.error, /Missing Authorization header/i);
  });

  test('6. Accessing protected route with invalid/malformed token returns 401 (never 500)', async () => {
    const res = await fetch(`${baseUrl}/api/protected/tenant-data`, {
      headers: { Authorization: 'Bearer invalid.token.payload' },
    });
    assert.strictEqual(res.status, 401, 'Expected HTTP 401 Unauthorized');
    const data = await res.json();
    assert.match(data.error, /Unauthorized/i);
  });

  test("7. Tenant Isolation: Tenant A's token strictly scopes data to Tenant A and cannot access Tenant B's context", async () => {
    // 1. Login as Tenant A (Free demo tenant)
    const loginResA = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'free-tenant@example.com',
        password: 'Password123!',
      }),
    });
    const dataA = await loginResA.json();
    const tokenA = dataA.token;

    // 2. Login as Tenant B (Pro demo tenant)
    const loginResB = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'pro-tenant@example.com',
        password: 'Password123!',
      }),
    });
    const dataB = await loginResB.json();
    const tokenB = dataB.token;

    // Verify tokens are distinct
    assert.notStrictEqual(tokenA, tokenB);

    // 3. Request protected resource with Tenant A's token
    const resA = await fetch(`${baseUrl}/api/protected/tenant-data`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.strictEqual(resA.status, 200);
    const tenantPayloadA = await resA.json();

    // 4. Request protected resource with Tenant B's token
    const resB = await fetch(`${baseUrl}/api/protected/tenant-data`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.strictEqual(resB.status, 200);
    const tenantPayloadB = await resB.json();

    // Assert strict tenant isolation
    assert.strictEqual(tenantPayloadA.tenant.email, 'free-tenant@example.com');
    assert.strictEqual(tenantPayloadA.tenant.plan_name, 'free');
    assert.strictEqual(tenantPayloadA.tenant.api_call_limit, 1000);

    assert.strictEqual(tenantPayloadB.tenant.email, 'pro-tenant@example.com');
    assert.strictEqual(tenantPayloadB.tenant.plan_name, 'pro');
    assert.strictEqual(tenantPayloadB.tenant.api_call_limit, 10000);

    assert.notStrictEqual(tenantPayloadA.tenantId, tenantPayloadB.tenantId, 'Tenant IDs must be isolated');
  });
});
