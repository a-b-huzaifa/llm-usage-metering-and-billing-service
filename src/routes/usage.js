import { Router } from 'express';
import { authenticateTenant } from '../middleware/auth.js';
import { getUsageForMonth } from '../repositories/usageRepository.js';
import { calculateMonthlyTotal } from '../services/costService.js';

const router = Router();

/**
 * GET /usage
 * 
 * Retrieves current billing month consumption, plan limits, remaining allowances,
 * and monetary costs for the authenticated tenant.
 * 
 * Strict Tenant Isolation:
 * Tenant ID is derived exclusively from req.tenantId (JWT payload), never from query parameters.
 */
router.get('/usage', authenticateTenant, async (req, res) => {
  try {
    const tenant = req.tenant;
    const tenantId = req.tenantId;

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1; // 1-indexed UTC month

    // Fetch consumed quantities for current calendar month
    const apiCallsUsed = await getUsageForMonth(tenantId, 'api_call', year, month);
    const tokensUsed = await getUsageForMonth(tenantId, 'ai_tokens', year, month);

    // Read plan limits attached to tenant
    const apiCallLimit = tenant.api_call_limit;
    const tokenLimit = tenant.token_limit;

    // Remaining allowance must never drop below 0
    const apiCallsRemaining = Math.max(0, apiCallLimit - apiCallsUsed);
    const tokensRemaining = Math.max(0, tokenLimit - tokensUsed);

    // Compute cost breakdown via costService
    const costBreakdown = await calculateMonthlyTotal(tenantId, year, month);

    return res.status(200).json({
      period: {
        year,
        month,
      },
      api_calls: {
        used: apiCallsUsed,
        limit: apiCallLimit,
        remaining: apiCallsRemaining,
        cost_cents: costBreakdown.api_call_cost_cents,
      },
      ai_tokens: {
        used: tokensUsed,
        limit: tokenLimit,
        remaining: tokensRemaining,
        cost_cents: costBreakdown.token_cost_cents,
      },
      total_cost_cents: costBreakdown.total_cost_cents,
      plan: tenant.plan_name || 'free',
      subscription_status: tenant.subscription_status || null,
    });
  } catch (error) {
    console.error('Error fetching tenant usage summary:', error);
    return res.status(500).json({
      error: 'Internal server error retrieving usage data',
    });
  }
});

export default router;
