import { Router } from 'express';
import { authenticateTenant } from '../middleware/auth.js';
import { createCheckoutSession } from '../services/mockPaymentService.js';

const router = Router();

/**
 * POST /checkout/create-session
 * 
 * Simulates initiating a Stripe Checkout session to upgrade to Pro tier.
 * Protected by authenticateTenant middleware.
 */
router.post('/create-session', authenticateTenant, (req, res) => {
  try {
    const tenantId = req.tenantId;
    const tenantEmail = req.tenant.email;

    const session = createCheckoutSession(tenantId, tenantEmail, 'pro');

    return res.status(200).json({
      session_id: session.session_id,
      message:
        "Mock checkout session created. Use POST /checkout/:session_id/complete to simulate payment completion (this mimics what Stripe's Checkout page would normally do).",
    });
  } catch (error) {
    console.error('Error creating mock checkout session:', error);
    return res.status(500).json({
      error: 'Internal server error creating checkout session',
    });
  }
});

export default router;
