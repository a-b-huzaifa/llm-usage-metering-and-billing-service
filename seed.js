import bcrypt from 'bcrypt';
import { pool } from './src/db.js';

async function seedDatabase() {
  console.log('--- Starting Database Seeding ---');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Seed Plans (Free and Pro)
    console.log('Seeding plans...');
    const freePlanRes = await client.query(
      `INSERT INTO plans (name, api_call_limit, token_limit, price_in_cents)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (name) DO UPDATE 
         SET api_call_limit = EXCLUDED.api_call_limit,
             token_limit = EXCLUDED.token_limit,
             price_in_cents = EXCLUDED.price_in_cents
       RETURNING id, name, api_call_limit, token_limit, price_in_cents;`,
      ['free', 1000, 100000, 0]
    );
    const freePlan = freePlanRes.rows[0];

    const proPlanRes = await client.query(
      `INSERT INTO plans (name, api_call_limit, token_limit, price_in_cents)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (name) DO UPDATE 
         SET api_call_limit = EXCLUDED.api_call_limit,
             token_limit = EXCLUDED.token_limit,
             price_in_cents = EXCLUDED.price_in_cents
       RETURNING id, name, api_call_limit, token_limit, price_in_cents;`,
      ['pro', 10000, 1000000, 2900]
    );
    const proPlan = proPlanRes.rows[0];

    console.log(` Plans created/verified: Free (${freePlan.id}), Pro (${proPlan.id})`);

    // 2. Seed Tenants (Free Tenant & Pro Tenant)
    console.log('Seeding demo tenants...');
    const defaultPassword = 'Password123!';
    const passwordHash = await bcrypt.hash(defaultPassword, 10);

    const freeTenantRes = await client.query(
      `INSERT INTO tenants (name, email, password_hash, plan_id, stripe_customer_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO UPDATE
         SET name = EXCLUDED.name,
             password_hash = EXCLUDED.password_hash,
             plan_id = EXCLUDED.plan_id,
             stripe_customer_id = EXCLUDED.stripe_customer_id
       RETURNING id, name, email, plan_id, stripe_customer_id;`,
      ['Free Tier Demo Tenant', 'free-tenant@example.com', passwordHash, freePlan.id, 'cus_free_placeholder_001']
    );
    const freeTenant = freeTenantRes.rows[0];

    const proTenantRes = await client.query(
      `INSERT INTO tenants (name, email, password_hash, plan_id, stripe_customer_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO UPDATE
         SET name = EXCLUDED.name,
             password_hash = EXCLUDED.password_hash,
             plan_id = EXCLUDED.plan_id,
             stripe_customer_id = EXCLUDED.stripe_customer_id
       RETURNING id, name, email, plan_id, stripe_customer_id;`,
      ['Pro Tier Demo Tenant', 'pro-tenant@example.com', passwordHash, proPlan.id, 'cus_pro_placeholder_002']
    );
    const proTenant = proTenantRes.rows[0];

    console.log(` Tenants created/verified: Free Tenant (${freeTenant.email}), Pro Tenant (${proTenant.email})`);

    // 3. Seed Subscriptions for Pro Tenant
    console.log('Seeding demo subscription for Pro tenant...');
    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    await client.query(
      `INSERT INTO subscriptions (tenant_id, stripe_subscription_id, stripe_price_id, status, current_period_start, current_period_end)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (stripe_subscription_id) DO UPDATE
         SET status = EXCLUDED.status,
             current_period_start = EXCLUDED.current_period_start,
             current_period_end = EXCLUDED.current_period_end;`,
      [proTenant.id, 'sub_pro_placeholder_001', 'price_pro_monthly_placeholder', 'active', periodStart, periodEnd]
    );

    // 4. Seed Usage Events for Free Tenant near (but not at) quota limits
    // Free Quota: 1,000 API calls & 100,000 AI tokens
    // Target Seeded Usage: 950 API calls & 95,000 AI tokens (95% of quota)
    console.log('Seeding usage events for Free tenant near quota...');

    // Clear old usage events for idempotent re-runs
    await client.query(`DELETE FROM usage_events WHERE tenant_id = $1;`, [freeTenant.id]);

    const usageBatches = [
      { event_type: 'api_call', quantity: 300, key: 'seed_evt_free_api_1' },
      { event_type: 'api_call', quantity: 250, key: 'seed_evt_free_api_2' },
      { event_type: 'api_call', quantity: 200, key: 'seed_evt_free_api_3' },
      { event_type: 'api_call', quantity: 200, key: 'seed_evt_free_api_4' }, // Total api_calls = 950 / 1000 (95%)

      { event_type: 'ai_tokens', quantity: 30000, key: 'seed_evt_free_tokens_1' },
      { event_type: 'ai_tokens', quantity: 25000, key: 'seed_evt_free_tokens_2' },
      { event_type: 'ai_tokens', quantity: 20000, key: 'seed_evt_free_tokens_3' },
      { event_type: 'ai_tokens', quantity: 20000, key: 'seed_evt_free_tokens_4' }, // Total ai_tokens = 95,000 / 100,000 (95%)
    ];

    for (const evt of usageBatches) {
      await client.query(
        `INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key, created_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (idempotency_key) DO NOTHING;`,
        [freeTenant.id, evt.event_type, evt.quantity, evt.key]
      );
    }

    await client.query('COMMIT');
    console.log(' Database seeded successfully!');

    // Verification summary
    const usageSummary = await client.query(
      `SELECT event_type, SUM(quantity) as total_used
       FROM usage_events
       WHERE tenant_id = $1
       GROUP BY event_type;`,
      [freeTenant.id]
    );

    console.log('\n--- Free Tenant Seeded Usage Verification ---');
    console.log(`Tenant ID: ${freeTenant.id}`);
    console.log(`Tenant Email: ${freeTenant.email}`);
    for (const row of usageSummary.rows) {
      const limit = row.event_type === 'api_call' ? freePlan.api_call_limit : freePlan.token_limit;
      const pct = ((row.total_used / limit) * 100).toFixed(1);
      console.log(`- ${row.event_type}: ${row.total_used} / ${limit} (${pct}% of quota)`);
    }
    console.log('--------------------------------------------\n');

  } catch (error) {
    await client.query('ROLLBACK');
    console.error(' Seeding failed:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
    console.log('Database connection pool closed.');
  }
}

seedDatabase();
