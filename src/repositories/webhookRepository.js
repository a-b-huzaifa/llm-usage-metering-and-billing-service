import { pool } from '../db.js';

/**
 * Checks if a webhook event has already been processed by checking the unique event ID.
 * @param {string} eventId - Unique event identifier (e.g. evt_...)
 * @returns {Promise<boolean>} True if already processed, false otherwise
 */
export async function hasProcessedEvent(eventId) {
  const query = `
    SELECT 1 FROM webhook_events
    WHERE stripe_event_id = $1;
  `;
  const result = await pool.query(query, [eventId]);
  return result.rowCount > 0;
}

/**
 * Marks a webhook event as processed by inserting it into webhook_events.
 * If the insert fails due to unique constraint violation (code 23505 - concurrent processing),
 * catches that error and returns false (caller treats as already processed).
 * 
 * @param {string} eventId - Unique event identifier
 * @param {string} eventType - Event type name (e.g. checkout.session.completed)
 * @returns {Promise<boolean>} True if newly recorded, false if already recorded / duplicate
 */
export async function markEventProcessed(eventId, eventType) {
  const query = `
    INSERT INTO webhook_events (stripe_event_id, event_type, processed_at)
    VALUES ($1, $2, NOW())
    RETURNING id;
  `;

  try {
    await pool.query(query, [eventId, eventType]);
    return true;
  } catch (error) {
    if (error.code === '23505') {
      // Unique violation: event was processed concurrently
      return false;
    }
    throw error;
  }
}

export default {
  hasProcessedEvent,
  markEventProcessed,
};
