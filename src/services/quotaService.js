import { getUsageForMonth } from '../repositories/usageRepository.js';

/**
 * Checks if a requested usage quantity is within the tenant's plan quota for the current calendar month.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {Object} plan - Plan object containing api_call_limit and token_limit
 * @param {'api_call'|'ai_tokens'} eventType - Type of usage event
 * @param {number} requestedQuantity - Units requested to be consumed
 * @returns {Promise<{ allowed: boolean, reason?: string, used: number, limit: number, remaining: number, eventType?: string }>}
 */
export async function checkQuota(tenantId, plan, eventType, requestedQuantity) {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1; // 1-indexed UTC month

  const used = await getUsageForMonth(tenantId, eventType, year, month);
  const limit = eventType === 'api_call' ? plan.api_call_limit : plan.token_limit;

  if (used + requestedQuantity <= limit) {
    return {
      allowed: true,
      used,
      limit,
      remaining: Math.max(0, limit - used - requestedQuantity),
    };
  }

  const resourceName = eventType === 'api_call' ? 'API calls' : 'AI tokens';
  return {
    allowed: false,
    reason: `Monthly quota exceeded for ${resourceName}: current usage is ${used} of ${limit} limit (attempted +${requestedQuantity})`,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    eventType,
  };
}

/**
 * Validates quotas for both API calls (1 call) and AI tokens (tokenCount).
 * Returns the first failing quota result, or { allowed: true } if both are within limits.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {Object} plan - Plan object from tenant
 * @param {number} tokenCount - Number of AI tokens requested
 * @returns {Promise<{ allowed: boolean, reason?: string, used?: number, limit?: number, remaining?: number, eventType?: string }>}
 */
export async function checkAllQuotas(tenantId, plan, tokenCount) {
  // 1. Check API Call quota (quantity: 1)
  const apiCheck = await checkQuota(tenantId, plan, 'api_call', 1);
  if (!apiCheck.allowed) {
    return apiCheck;
  }

  // 2. Check AI Token quota (quantity: tokenCount)
  const tokenCheck = await checkQuota(tenantId, plan, 'ai_tokens', tokenCount);
  if (!tokenCheck.allowed) {
    return tokenCheck;
  }

  return { allowed: true };
}

export default {
  checkQuota,
  checkAllQuotas,
};
