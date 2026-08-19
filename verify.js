import { pool } from './src/db.js';

async function verify() {
  console.log('\n================ DATABASE VERIFICATION ================');

  // 1. Check Plans
  const plans = await pool.query('SELECT name, api_call_limit, token_limit, price_in_cents FROM plans ORDER BY price_in_cents ASC;');
  console.log('\n1. PLANS:');
  console.table(plans.rows);

  // 2. Check Tenants
  const tenants = await pool.query(`
    SELECT t.name, t.email, p.name as plan_name, t.stripe_customer_id 
    FROM tenants t 
    JOIN plans p ON t.plan_id = p.id
    ORDER BY t.name ASC;
  `);
  console.log('\n2. TENANTS:');
  console.table(tenants.rows);

  // 3. Check Subscriptions
  const subscriptions = await pool.query(`
    SELECT t.email, s.stripe_subscription_id, s.stripe_price_id, s.status, s.current_period_start, s.current_period_end
    FROM subscriptions s
    JOIN tenants t ON s.tenant_id = t.id;
  `);
  console.log('\n3. SUBSCRIPTIONS:');
  console.table(subscriptions.rows);

  // 4. Check Usage Events Summary
  const usage = await pool.query(`
    SELECT t.email, p.name as plan, u.event_type, SUM(u.quantity) as total_used, COUNT(u.id) as total_events
    FROM usage_events u
    JOIN tenants t ON u.tenant_id = t.id
    JOIN plans p ON t.plan_id = p.id
    GROUP BY t.email, p.name, u.event_type;
  `);
  console.log('\n4. USAGE EVENTS BREAKDOWN:');
  console.table(usage.rows);

  // 5. Verify No Float/Decimal columns
  const floatCols = await pool.query(`
    SELECT table_name, column_name, data_type 
    FROM information_schema.columns 
    WHERE table_schema = 'public' 
      AND data_type IN ('real', 'double precision', 'float', 'numeric');
  `);
  console.log('\n5. FLOAT/REAL/NUMERIC COLUMNS (Expect 0 rows):');
  console.table(floatCols.rows);

  // 6. Check Unique Constraints & Indexes
  const indexes = await pool.query(`
    SELECT tablename, indexname, indexdef 
    FROM pg_indexes 
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname;
  `);
  console.log('\n6. INDEXES:');
  console.table(indexes.rows);

  console.log('=======================================================\n');
  await pool.end();
}

verify().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
