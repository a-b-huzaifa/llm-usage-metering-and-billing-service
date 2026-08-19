import { pool } from '../db.js';

/**
 * Get tenant by primary key ID
 * @param {string} id - Tenant UUID
 * @returns {Promise<Object|null>} Tenant record or null
 */
export async function getTenantById(id) {
  const query = `
    SELECT id, name, email, password_hash, plan_id, stripe_customer_id, created_at
    FROM tenants
    WHERE id = $1;
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
}

/**
 * Get tenant by email
 * @param {string} email - Tenant email address
 * @returns {Promise<Object|null>} Tenant record or null
 */
export async function getTenantByEmail(email) {
  const query = `
    SELECT id, name, email, password_hash, plan_id, stripe_customer_id, created_at
    FROM tenants
    WHERE email = $1;
  `;
  const result = await pool.query(query, [email]);
  return result.rows[0] || null;
}

/**
 * Get tenant joined with plan details (limits, tier name)
 * Used heavily for authentication context and quota enforcement.
 * @param {string} id - Tenant UUID
 * @returns {Promise<Object|null>} Tenant record with plan limits or null
 */
export async function getTenantWithPlan(id) {
  const query = `
    SELECT 
      t.id,
      t.name,
      t.email,
      t.plan_id,
      t.stripe_customer_id,
      t.created_at,
      p.name AS plan_name,
      p.api_call_limit,
      p.token_limit,
      p.price_in_cents,
      s.status AS subscription_status
    FROM tenants t
    JOIN plans p ON t.plan_id = p.id
    LEFT JOIN LATERAL (
      SELECT status
      FROM subscriptions
      WHERE tenant_id = t.id
      ORDER BY created_at DESC
      LIMIT 1
    ) s ON true
    WHERE t.id = $1;
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
}

/**
 * Find plan by tier name ('free', 'pro')
 * @param {string} name - Plan tier name
 * @returns {Promise<Object|null>} Plan record or null
 */
export async function getPlanByName(name) {
  const query = `
    SELECT id, name, api_call_limit, token_limit, price_in_cents, created_at
    FROM plans
    WHERE name = $1;
  `;
  const result = await pool.query(query, [name]);
  return result.rows[0] || null;
}

/**
 * Create a new tenant record
 * @param {Object} tenantData
 * @param {string} tenantData.name
 * @param {string} tenantData.email
 * @param {string} tenantData.passwordHash
 * @param {string} tenantData.planId
 * @param {string} [tenantData.stripeCustomerId]
 * @returns {Promise<Object>} Created tenant
 */
export async function createTenant({ name, email, passwordHash, planId, stripeCustomerId = null }) {
  const query = `
    INSERT INTO tenants (name, email, password_hash, plan_id, stripe_customer_id)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, name, email, plan_id, stripe_customer_id, created_at;
  `;
  const result = await pool.query(query, [name, email, passwordHash, planId, stripeCustomerId]);
  return result.rows[0];
}
