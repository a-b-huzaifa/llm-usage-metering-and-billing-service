import { Router } from 'express';
import { authenticateTenant } from '../middleware/auth.js';
import { pool } from '../db.js';

const router = Router();

/**
 * POST /subscription/cancel
 * 
 * Simulates canceling a subscription (mimicking a customer.subscription.deleted event).
 * Protected by authenticateTenant middleware.
 */
router.post('/cancel', authenticateTenant, async (req, res) => {
  try {
    const tenantId = req.tenantId;

    // 1. Look up existing subscription for this tenant
    const subRes = await pool.query(
      `SELECT id, status FROM subscriptions 
       WHERE tenant_id = $1 
       ORDER BY created_at DESC 
       LIMIT 1`,
      [tenantId]
    );

    if (subRes.rows.length === 0) {
      return res.status(404).json({
        error: 'No active or existing subscription found for this tenant',
      });
    }

    // 2. Mark subscription status as canceled
    await pool.query(
      `UPDATE subscriptions 
       SET status = 'canceled' 
       WHERE tenant_id = $1`,
      [tenantId]
    );

    return res.status(200).json({
      status: 'canceled',
      message: 'Subscription canceled. Plan will revert to Free limits immediately.',
    });
  } catch (error) {
    console.error('Error canceling subscription:', error);
    return res.status(500).json({
      error: 'Internal server error canceling subscription',
    });
  }
});

export default router;
