import { pool } from '../db.js';

/**
 * Fetches a single usage event by its unique idempotency key.
 * @param {string} idempotencyKey - Unique client idempotency key
 * @returns {Promise<Object|null>} Usage event row or null
 */
export async function getUsageEventByIdempotencyKey(idempotencyKey) {
  const query = `
    SELECT id, tenant_id, event_type, quantity, idempotency_key, created_at
    FROM usage_events
    WHERE idempotency_key = $1;
  `;
  const result = await pool.query(query, [idempotencyKey]);
  return result.rows[0] || null;
}

/**
 * Attempts to insert a usage event.
 * If the idempotency_key already exists (unique constraint violation, Postgres error code 23505),
 * catches that specific error and returns the EXISTING row instead of throwing.
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {'api_call'|'ai_tokens'} eventType - Type of usage event
 * @param {number} quantity - Quantity of usage (integer)
 * @param {string} idempotencyKey - Unique idempotency key
 * @returns {Promise<Object>} The newly created or existing row, with an isDuplicate boolean indicator
 */
export async function recordUsageEvent(tenantId, eventType, quantity, idempotencyKey) {
  const insertQuery = `
    INSERT INTO usage_events (tenant_id, event_type, quantity, idempotency_key)
    VALUES ($1, $2, $3, $4)
    RETURNING id, tenant_id, event_type, quantity, idempotency_key, created_at;
  `;

  try {
    const result = await pool.query(insertQuery, [tenantId, eventType, quantity, idempotencyKey]);
    const row = result.rows[0];
    Object.defineProperty(row, '_isDuplicate', {
      value: false,
      enumerable: false,
      writable: true,
    });
    return row;
  } catch (error) {
    // 23505 is PostgreSQL unique_violation error code
    if (error.code === '23505') {
      const existingRow = await getUsageEventByIdempotencyKey(idempotencyKey);
      if (existingRow) {
        Object.defineProperty(existingRow, '_isDuplicate', {
          value: true,
          enumerable: false,
          writable: true,
        });
        return existingRow;
      }
    }
    // Re-throw any other database error
    throw error;
  }
}

/**
 * Calculates total usage for a given tenant, event type, and calendar month.
 * @param {string} tenantId - Tenant UUID
 * @param {'api_call'|'ai_tokens'} eventType - Type of usage event
 * @param {number} year - Full 4-digit year (e.g. 2026)
 * @param {number} month - 1-indexed calendar month (1 = Jan, 12 = Dec)
 * @returns {Promise<number>} Total quantity consumed within the month
 */
export async function getUsageForMonth(tenantId, eventType, year, month) {
  const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const endDate = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));

  const query = `
    SELECT COALESCE(SUM(quantity), 0)::BIGINT AS total_usage
    FROM usage_events
    WHERE tenant_id = $1
      AND event_type = $2
      AND created_at >= $3
      AND created_at < $4;
  `;

  const result = await pool.query(query, [tenantId, eventType, startDate, endDate]);
  return parseInt(result.rows[0]?.total_usage || '0', 10);
}
