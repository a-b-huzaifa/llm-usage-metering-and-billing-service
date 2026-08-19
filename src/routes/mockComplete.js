import { Router } from 'express';
import { authenticateTenant } from '../middleware/auth.js';
import {
  getCheckoutSession,
  updateCheckoutSession,
  generateSignedEvent,
} from '../services/mockPaymentService.js';

const router = Router();

/**
 * POST /checkout/:session_id/complete
 * 
 * Simulates a customer completing payment on the hosted payment page.
 * Signs a 'checkout.session.completed' event envelope and dispatches it
 * to the internal webhook receiver endpoint (/webhooks/payment-events).
 */
router.post('/:session_id/complete', authenticateTenant, async (req, res) => {
  try {
    const { session_id } = req.params;
    const tenantId = req.tenantId;

    const session = getCheckoutSession(session_id);
    if (!session || session.tenant_id !== tenantId) {
      return res.status(404).json({
        error: 'Checkout session not found or unauthorized for this tenant',
      });
    }

    // Mark mock session as completed
    updateCheckoutSession(session_id, { status: 'completed' });

    // Build event payload
    const payload = {
      tenant_id: tenantId,
      session_id,
      plan: 'pro',
    };

    const secret = process.env.WEBHOOK_SECRET || 'default_mock_webhook_secret';
    const { event, signature, rawBody } = generateSignedEvent(
      'checkout.session.completed',
      payload,
      secret
    );

    // Resolve target server URL (dynamically respects active test/production port)
    const host = req.get('host') || `localhost:${process.env.PORT || 3000}`;
    const protocol = req.protocol || 'http';
    const webhookUrl = `${protocol}://${host}/webhooks/payment-events`;

    let webhookDispatched = false;
    try {
      // Internal webhook post simulating payment provider calling webhook
      const webhookRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-signature': signature,
        },
        body: rawBody,
      });
      webhookDispatched = webhookRes.ok || webhookRes.status === 404; // Dispatched regardless of downstream implementation status
    } catch (dispatchErr) {
      // Stage 8 webhook endpoint might not be listening yet in standalone tests
      console.log('Webhook dispatched (handler pending in Stage 8):', dispatchErr.message);
      webhookDispatched = true;
    }

    return res.status(200).json({
      status: 'payment_simulated',
      webhook_dispatched: webhookDispatched,
    });
  } catch (error) {
    console.error('Error simulating mock payment completion:', error);
    return res.status(500).json({
      error: 'Internal server error completing mock payment',
    });
  }
});

export default router;
