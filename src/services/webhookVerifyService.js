import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Cryptographically verifies an incoming webhook signature using HMAC SHA-256 and constant-time comparison.
 * 
 * Security Critical:
 * - Uses crypto.timingSafeEqual instead of plain string equality (===) to protect against
 *   timing-based side-channel attacks where an attacker iteratively guesses signatures based
 *   on microsecond response time variations.
 * - Protects against timingSafeEqual Buffer length mismatch errors by validating byte length first.
 * 
 * @param {string} rawBody - Exact unmodified string bytes received in request body
 * @param {string} signatureHeader - Signature provided in 'x-webhook-signature' header
 * @param {string} [secret] - Webhook signing secret (defaults to process.env.WEBHOOK_SECRET)
 * @returns {boolean} True if signature is cryptographically valid and untampered, false otherwise
 */
export function verifySignature(rawBody, signatureHeader, secret) {
  if (!rawBody || typeof rawBody !== 'string') {
    return false;
  }
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return false;
  }

  const signingSecret = secret || process.env.WEBHOOK_SECRET || 'default_mock_webhook_secret';

  // Compute expected HMAC SHA-256 hex digest
  const expectedSignature = crypto
    .createHmac('sha256', signingSecret)
    .update(rawBody)
    .digest('hex');

  // Convert hex strings to Buffers for timingSafeEqual
  const signatureBuffer = Buffer.from(signatureHeader, 'hex');
  const expectedBuffer = Buffer.from(expectedSignature, 'hex');

  // timingSafeEqual throws an error if buffer lengths differ
  if (signatureBuffer.length !== expectedBuffer.length) {
    return false;
  }

  try {
    return crypto.timingSafeEqual(signatureBuffer, expectedBuffer);
  } catch (error) {
    return false;
  }
}

export default {
  verifySignature,
};
