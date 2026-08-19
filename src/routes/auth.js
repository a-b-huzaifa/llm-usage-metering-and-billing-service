import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import dotenv from 'dotenv';
import {
  getTenantByEmail,
  getPlanByName,
  createTenant,
  getTenantWithPlan,
} from '../repositories/tenantRepository.js';
import { authenticateTenant } from '../middleware/auth.js';

dotenv.config();

const router = Router();

const registerSchema = z.object({
  name: z.string().min(1, 'Name cannot be empty').optional(),
  email: z.string().email('Invalid email address format'),
  password: z.string().min(6, 'Password must be at least 6 characters long'),
});

const loginSchema = z.object({
  email: z.string().email('Invalid email address format'),
  password: z.string().min(1, 'Password is required'),
});

/**
 * Generate a signed JWT for a tenant
 * @param {Object} payload - Token payload (tenantId, email)
 * @returns {string} Signed JWT
 */
function generateToken(payload) {
  const secret = process.env.JWT_SECRET || 'fallback_secret_key';
  return jwt.sign(payload, secret, { expiresIn: '7d' });
}

/**
 * POST /auth/register
 * Registers a new tenant and assigns them to the default 'free' plan.
 */
router.post('/register', async (req, res) => {
  try {
    const parseResult = registerSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parseResult.error.flatten().fieldErrors,
      });
    }

    const { name, email, password } = parseResult.data;

    // Check if tenant email already exists
    const existingTenant = await getTenantByEmail(email);
    if (existingTenant) {
      return res.status(409).json({
        error: 'Tenant with this email already exists',
      });
    }

    // Retrieve default 'free' plan
    const freePlan = await getPlanByName('free');
    if (!freePlan) {
      return res.status(500).json({
        error: 'Default Free plan configuration not found in database',
      });
    }

    // Hash password with bcrypt
    const passwordHash = await bcrypt.hash(password, 10);
    const tenantName = name || email.split('@')[0];

    // Create tenant
    const newTenant = await createTenant({
      name: tenantName,
      email,
      passwordHash,
      planId: freePlan.id,
    });

    const token = generateToken({
      tenantId: newTenant.id,
      email: newTenant.email,
    });

    return res.status(201).json({
      message: 'Tenant registered successfully',
      token,
      tenant: {
        id: newTenant.id,
        name: newTenant.name,
        email: newTenant.email,
        plan_id: newTenant.plan_id,
        plan_name: freePlan.name,
        created_at: newTenant.created_at,
      },
    });
  } catch (err) {
    console.error('Registration error:', err);
    return res.status(500).json({
      error: 'Internal server error during registration',
    });
  }
});

/**
 * POST /auth/login
 * Validates tenant credentials and returns a JWT on success.
 * Always returns 401 with generic "Invalid credentials" on any mismatch.
 */
router.post('/login', async (req, res) => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parseResult.error.flatten().fieldErrors,
      });
    }

    const { email, password } = parseResult.data;

    // Look up tenant
    const tenant = await getTenantByEmail(email);
    if (!tenant) {
      // Generic invalid credentials message to prevent email enumeration
      return res.status(401).json({
        error: 'Invalid credentials',
      });
    }

    // Verify password hash
    const isPasswordValid = await bcrypt.compare(password, tenant.password_hash);
    if (!isPasswordValid) {
      return res.status(401).json({
        error: 'Invalid credentials',
      });
    }

    // Retrieve tenant plan information
    const tenantWithPlan = await getTenantWithPlan(tenant.id);

    const token = generateToken({
      tenantId: tenant.id,
      email: tenant.email,
    });

    return res.status(200).json({
      message: 'Login successful',
      token,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        email: tenant.email,
        plan_id: tenant.plan_id,
        plan_name: tenantWithPlan?.plan_name || 'free',
        created_at: tenant.created_at,
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({
      error: 'Internal server error during login',
    });
  }
});

/**
 * GET /auth/me
 * Protected endpoint returning authenticated tenant profile and plan limits
 */
router.get('/me', authenticateTenant, (req, res) => {
  return res.status(200).json({
    tenant: req.tenant,
  });
});

export default router;
