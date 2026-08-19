import { PRICING } from '../config/pricing.js';
import { getUsageForMonth } from '../repositories/usageRepository.js';

/**
 * Calculates the total cost of AI token consumption in integer cents.
 * 
 * Pricing Rules:
 * - Regular Input Tokens: priced at input_cost_per_1k_cents.
 * - Cached Input Tokens: priced at cached_input_cost_per_1k_cents (discounted).
 * - Output Tokens: priced at output_cost_per_1k_cents.
 * - Reasoning Tokens: priced at reasoning_cost_per_1k_cents (identical to output, NEVER free).
 * 
 * Precision Strategy:
 * Sub-cent units (milli-cents / per-token micro-units) are accumulated exactly
 * using integer multiplication against per-1k rates, and rounded up (Math.ceil)
 * to the nearest integer cent at the end to ensure no fractional loss.
 * 
 * @param {Object} tokenCounts
 * @param {number} [tokenCounts.inputTokens=0] - Regular prompt input tokens
 * @param {number} [tokenCounts.cachedInputTokens=0] - Context cached input tokens
 * @param {number} [tokenCounts.outputTokens=0] - Completion output tokens
 * @param {number} [tokenCounts.reasoningTokens=0] - Thinking / reasoning tokens
 * @returns {number} Total cost in integer cents
 */
export function calculateTokenCost({
  inputTokens = 0,
  cachedInputTokens = 0,
  outputTokens = 0,
  reasoningTokens = 0,
} = {}) {
  const safeInput = Math.max(0, parseInt(inputTokens || 0, 10));
  const safeCached = Math.max(0, parseInt(cachedInputTokens || 0, 10));
  const safeOutput = Math.max(0, parseInt(outputTokens || 0, 10));
  const safeReasoning = Math.max(0, parseInt(reasoningTokens || 0, 10));

  // Each token * rate gives thousandths of a cent (milli-cents)
  const inputSubcents = safeInput * PRICING.token_pricing.input_cost_per_1k_cents;
  const cachedSubcents = safeCached * PRICING.token_pricing.cached_input_cost_per_1k_cents;
  const outputSubcents = safeOutput * PRICING.token_pricing.output_cost_per_1k_cents;
  const reasoningSubcents = safeReasoning * PRICING.token_pricing.reasoning_cost_per_1k_cents;

  const totalSubcents = inputSubcents + cachedSubcents + outputSubcents + reasoningSubcents;

  // Ceiling division to integer cents
  const totalCents = Math.ceil(totalSubcents / 1000);
  return totalCents;
}

/**
 * Calculates the cost of HTTP/API invocations in integer cents.
 * @param {number} count - Total count of API calls
 * @returns {number} Total cost in integer cents
 */
export function calculateApiCallCost(count) {
  const safeCount = Math.max(0, parseInt(count || 0, 10));
  return safeCount * PRICING.api_call_cost_cents;
}

/**
 * Calculates aggregate monthly costs for a tenant across all metered resources.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {number} year - 4-digit year (e.g. 2026)
 * @param {number} month - 1-indexed calendar month (1-12)
 * @returns {Promise<{ api_call_cost_cents: number, token_cost_cents: number, total_cost_cents: number }>}
 */
export async function calculateMonthlyTotal(tenantId, year, month) {
  const apiCallCount = await getUsageForMonth(tenantId, 'api_call', year, month);
  const tokenCount = await getUsageForMonth(tenantId, 'ai_tokens', year, month);

  const apiCallCostCents = calculateApiCallCost(apiCallCount);
  const tokenCostCents = calculateTokenCost({ inputTokens: tokenCount });
  const totalCostCents = apiCallCostCents + tokenCostCents;

  return {
    api_call_cost_cents: apiCallCostCents,
    token_cost_cents: tokenCostCents,
    total_cost_cents: totalCostCents,
  };
}

export default {
  calculateTokenCost,
  calculateApiCallCost,
  calculateMonthlyTotal,
};
