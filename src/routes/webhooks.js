import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { verifySignature } from '../services/webhookVerifyService.js';
import { hasProcessedEvent, markEventProcessed } from '../repositories/webhookRepository.js';
import { updateTenantPlan, upsertSubscription } from '../repositories/subscriptionRepository.js';
import { getPlanByName } from '../repositories/tenantRepository.js';

const router = Router();

/**
 * POST /webhooks/payment-events
 * 
 * Ingests, cryptographically verifies, and idempotently processes payment events.
 * 
 * CRITICAL ARCHITECTURE NOTE:
 * This route operates exclusively on the RAW request body buffer before any JSON parsing.
 * Parsing and re-serializing JSON mutates whitespace, key order, and formatting,
 * which invalidates HMAC SHA-256 signatures.
 */
router.post('/payment-events', async (req, res) => {
  try {
    const signatureHeader = req.headers['x-webhook-signature'];

    // Convert raw body buffer to exact UTF-8 string
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body.toString('utf-8')
      : typeof req.body === 'string'
      ? req.body
      : JSON.stringify(req.body || {});

    // 1. Cryptographic Signature Verification (Zero trust: verify BEFORE any parsing or business logic)
    const secret = process.env.WEBHOOK_SECRET || 'default_mock_webhook_secret';
    const isSignatureValid = verifySignature(rawBody, signatureHeader, secret);

    if (!isSignatureValid) {
      console.warn('⚠️ Webhook signature verification failed. Rejecting forged/untrusted event.');
      return res.status(400).json({ error: 'invalid_signature' });
    }

    // 2. Parse verified payload now that it is authenticated and integrity-checked
    let event;
    try {
      event = JSON.parse(rawBody);
    } catch (parseErr) {
      console.error('Failed to parse verified webhook JSON body:', parseErr);
      return res.status(400).json({ error: 'invalid_payload_json' });
    }

    const { id: eventId, type: eventType, data } = event;

    if (!eventId || !eventType) {
      return res.status(400).json({ error: 'malformed_event_structure' });
    }

    // 3. Deduplication Check (Idempotency guarantee against at-least-once deliveries)
    const alreadyProcessed = await hasProcessedEvent(eventId);
    if (alreadyProcessed) {
      console.log(`ℹ️ Webhook event [${eventId}] was already processed. Ignoring duplicate.`);
      return res.status(200).json({ status: 'duplicate_ignored' });
    }

    // 4. Dispatch event handlers based on event type
    switch (eventType) {
      case 'checkout.session.completed': {
        const sessionObj = data?.object || {};
        const tenantId = sessionObj.tenant_id;

        if (tenantId) {
          const proPlan = await getPlanByName('pro');
          if (proPlan) {
            // Upgrade tenant to Pro tier
            await updateTenantPlan(tenantId, proPlan.id);
            // Upsert active subscription record
            const subscriptionId = `sub_${uuidv4()}`;
            await upsertSubscription(tenantId, subscriptionId, 'active');
            console.log(` Tenant [${tenantId}] successfully upgraded to Pro plan via webhook.`);
          }
        }
        break;
      }

      default: {
        // Unknown event types must return 200 to prevent delivery retries from provider
        console.log(`ℹ️ Received unhandled event type [${eventType}]. Acknowledging.`);
        break;
      }
    }

    // 5. Mark event as processed in audit table
    await markEventProcessed(eventId, eventType);

    return res.status(200).json({ status: 'processed' });
  } catch (error) {
    console.error('Unhandled error in webhook receiver:', error);
    return res.status(500).json({ error: 'internal_webhook_error' });
  }
});

export default router;
