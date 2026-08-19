import { pool } from '../db.js';

/**
 * Inserts or updates an active subscription for a tenant.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {string} subscriptionId - Stripe-style subscription ID (e.g. sub_...)
 * @param {string} [status='active'] - Status of subscription
 * @param {string} [priceId='price_pro_monthly'] - Plan price ID
 * @returns {Promise<Object>} Upserted subscription row
 */
export async function upsertSubscription(
  tenantId,
  subscriptionId,
  status = 'active',
  priceId = 'price_pro_monthly'
) {
  const query = `
    INSERT INTO subscriptions (
      tenant_id,
      stripe_subscription_id,
      stripe_price_id,
      status,
      current_period_start,
      current_period_end
    )
    VALUES ($1, $2, $3, $4, NOW(), NOW() + INTERVAL '1 month')
    ON CONFLICT (stripe_subscription_id) DO UPDATE
      SET status = EXCLUDED.status,
          current_period_start = EXCLUDED.current_period_start,
          current_period_end = EXCLUDED.current_period_end
    RETURNING id, tenant_id, stripe_subscription_id, stripe_price_id, status, current_period_start, current_period_end;
  `;

  const result = await pool.query(query, [tenantId, subscriptionId, priceId, status]);
  return result.rows[0];
}

/**
 * Updates a tenant's assigned plan.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {string} planId - Plan UUID
 * @returns {Promise<Object>} Updated tenant row
 */
export async function updateTenantPlan(tenantId, planId) {
  const query = `
    UPDATE tenants
    SET plan_id = $2
    WHERE id = $1
    RETURNING id, name, email, plan_id, stripe_customer_id, created_at;
  `;

  const result = await pool.query(query, [tenantId, planId]);
  return result.rows[0] || null;
}

/**
 * Retrieves the latest subscription for a tenant.
 * @param {string} tenantId - Tenant UUID
 * @returns {Promise<Object|null>} Subscription row or null
 */
export async function getSubscriptionByTenantId(tenantId) {
  const query = `
    SELECT id, tenant_id, stripe_subscription_id, stripe_price_id, status, current_period_start, current_period_end, created_at
    FROM subscriptions
    WHERE tenant_id = $1
    ORDER BY created_at DESC
    LIMIT 1;
  `;
  const result = await pool.query(query, [tenantId]);
  return result.rows[0] || null;
}

export default {
  upsertSubscription,
  updateTenantPlan,
  getSubscriptionByTenantId,
};
