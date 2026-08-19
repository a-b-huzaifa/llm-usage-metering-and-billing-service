import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import dotenv from 'dotenv';

dotenv.config();

// In-memory registry for mock checkout sessions
const checkoutSessions = new Map();

/**
 * Computes an HMAC SHA-256 signature for a raw payload string using a secret.
 * @param {string} rawBody - Exact JSON string payload
 * @param {string} secret - Webhook signing secret
 * @returns {string} Hex-encoded HMAC SHA-256 signature
 */
export function computeHmacSignature(rawBody, secret) {
  const signingSecret = secret || process.env.WEBHOOK_SECRET || 'default_mock_webhook_secret';
  return crypto.createHmac('sha256', signingSecret).update(rawBody).digest('hex');
}

/**
 * Creates a local mock checkout session object (simulating Stripe Checkout session initiation).
 * 
 * @param {string} tenantId - Tenant UUID
 * @param {string} tenantEmail - Tenant email address
 * @param {'pro'} [plan='pro'] - Plan tier to upgrade to
 * @returns {Object} Created session object
 */
export function createCheckoutSession(tenantId, tenantEmail, plan = 'pro') {
  const sessionId = uuidv4();
  const session = {
    session_id: sessionId,
    tenant_id: tenantId,
    email: tenantEmail,
    plan,
    status: 'pending_payment',
    created_at: new Date(),
  };

  checkoutSessions.set(sessionId, session);
  return session;
}

/**
 * Retrieves a checkout session by ID.
 * @param {string} sessionId
 * @returns {Object|null} Session object or null
 */
export function getCheckoutSession(sessionId) {
  return checkoutSessions.get(sessionId) || null;
}

/**
 * Updates a checkout session.
 * @param {string} sessionId
 * @param {Object} updates
 * @returns {Object|null}
 */
export function updateCheckoutSession(sessionId, updates) {
  const existing = checkoutSessions.get(sessionId);
  if (!existing) return null;
  const updated = { ...existing, ...updates, updated_at: new Date() };
  checkoutSessions.set(sessionId, updated);
  return updated;
}

/**
 * Generates a signed webhook event mimicking Stripe's signed event envelopes.
 * 
 * @param {string} eventType - E.g. 'checkout.session.completed'
 * @param {Object} payload - Event data payload
 * @param {string} [secret] - Signing secret (defaults to process.env.WEBHOOK_SECRET)
 * @param {Object} [options] - Optional fixed ID and timestamp for deterministic signing
 * @returns {{ event: Object, signature: string, rawBody: string }}
 */
export function generateSignedEvent(eventType, payload, secret, options = {}) {
  const eventId = options.id || `evt_${uuidv4()}`;
  const created = options.created !== undefined ? options.created : Date.now();

  const event = {
    id: eventId,
    type: eventType,
    data: {
      object: payload,
    },
    created,
  };

  const rawBody = JSON.stringify(event);
  const signature = computeHmacSignature(rawBody, secret);

  return {
    event,
    signature,
    rawBody,
  };
}

export default {
  createCheckoutSession,
  getCheckoutSession,
  updateCheckoutSession,
  generateSignedEvent,
  computeHmacSignature,
};
