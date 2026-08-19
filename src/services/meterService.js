import { recordUsageEvent } from '../repositories/usageRepository.js';

/**
 * Records a usage event idempotently.
 * 
 * Guarantees that even under concurrent execution or network retries with the same
 * idempotency key, the database state remains unchanged and the duplicate flag
 * is accurately reported to the caller.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {'api_call'|'ai_tokens'} eventType - Event type ('api_call' or 'ai_tokens')
 * @param {number} quantity - Quantity of units consumed
 * @param {string} idempotencyKey - Unique idempotency key
 * @returns {Promise<{ duplicate: boolean, event: Object }>} Result indicating whether event was duplicate
 */
export async function recordUsage(tenantId, eventType, quantity, idempotencyKey) {
  if (!tenantId || !eventType || quantity === undefined || !idempotencyKey) {
    throw new Error('Missing required arguments for recordUsage');
  }

  const row = await recordUsageEvent(tenantId, eventType, quantity, idempotencyKey);
  const isDuplicate = Boolean(row._isDuplicate);

  return {
    duplicate: isDuplicate,
    event: row,
  };
}

export default {
  recordUsage,
};
