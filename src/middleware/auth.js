import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import { getTenantWithPlan } from '../repositories/tenantRepository.js';

dotenv.config();

/**
 * Authentication and Tenant Isolation Middleware
 * 
 * Verifies Bearer JWT tokens, extracts tenant context, loads the tenant's plan limits,
 * and attaches req.tenantId and req.tenant to downstream handlers.
 * 
 * Guarantees that any authentication or token issue strictly yields HTTP 401
 * with a descriptive error message — never HTTP 500.
 */
export async function authenticateTenant(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        error: 'Unauthorized: Missing Authorization header',
      });
    }

    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
      return res.status(401).json({
        error: 'Unauthorized: Invalid Authorization header format. Expected "Bearer <token>"',
      });
    }

    const token = parts[1];
    const secret = process.env.JWT_SECRET || 'fallback_secret_key';

    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch (jwtErr) {
      if (jwtErr.name === 'TokenExpiredError') {
        return res.status(401).json({ error: 'Unauthorized: Token has expired' });
      }
      return res.status(401).json({ error: 'Unauthorized: Invalid token signature' });
    }

    const tenantId = decoded.tenantId || decoded.id;
    if (!tenantId) {
      return res.status(401).json({ error: 'Unauthorized: Malformed token payload' });
    }

    // Load tenant and associated plan limits
    const tenant = await getTenantWithPlan(tenantId);
    if (!tenant) {
      return res.status(401).json({ error: 'Unauthorized: Tenant account not found or deactivated' });
    }

    // Check subscription status: if 'past_due' or 'canceled', override to Free plan limits
    if (
      tenant.plan_name === 'pro' &&
      (tenant.subscription_status === 'canceled' || tenant.subscription_status === 'past_due')
    ) {
      console.warn(
        `Tenant ${tenant.id} has plan_id=pro but subscription_status=${tenant.subscription_status} — enforcing Free limits`
      );
      tenant.api_call_limit = 1000;
      tenant.token_limit = 100000;
      tenant.plan_name = 'free';
      tenant.price_in_cents = 0;
    }

    // Attach verified tenant context to request
    req.tenantId = tenant.id;
    req.tenant = tenant;

    return next();
  } catch (err) {
    // Auth failures must strictly return 401, never 500
    console.error('Authentication error caught:', err.message);
    return res.status(401).json({
      error: 'Unauthorized: Authentication failed',
    });
  }
}

export default authenticateTenant;
