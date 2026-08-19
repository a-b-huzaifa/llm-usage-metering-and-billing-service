import { Router } from 'express';
import { z } from 'zod';
import { authenticateTenant } from '../middleware/auth.js';
import { recordUsage } from '../services/meterService.js';
import { checkAllQuotas } from '../services/quotaService.js';
import { getUsageEventByIdempotencyKey } from '../repositories/usageRepository.js';

const router = Router();

const generateBodySchema = z.object({
  token_count: z
    .number()
    .int('Token count must be an integer')
    .min(1, 'Token count must be at least 1')
    .max(50000, 'Token count cannot exceed 50,000')
    .optional()
    .default(1000),
});

/**
 * POST /generate (Simulated AI Generation Billable Action with Quota Enforcement)
 * 
 * 1. Requires valid JWT authentication (via authenticateTenant middleware).
 * 2. Requires an Idempotency-Key header to guarantee at-most-once execution.
 * 3. Enforces plan-tier quotas prior to recording consumption:
 *    - Rejects with HTTP 402 (Payment Required) for Free tier quota exhaustion.
 *    - Rejects with HTTP 429 (Too Many Requests) for Pro tier quota exhaustion.
 * 4. Records 1 api_call event and token_count ai_tokens event only after passing quota.
 * 5. Responds with HTTP 200 on success.
 */
router.post('/generate', authenticateTenant, async (req, res) => {
  try {
    const idempotencyKey = req.headers['idempotency-key'];

    if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
      return res.status(400).json({
        error: "Missing required 'Idempotency-Key' header. All billable requests must supply a unique Idempotency-Key header to prevent duplicate metering.",
      });
    }

    const trimmedKey = idempotencyKey.trim();

    // Validate request body
    const bodyResult = generateBodySchema.safeParse(req.body || {});
    if (!bodyResult.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: bodyResult.error.flatten().fieldErrors,
      });
    }

    const { token_count } = bodyResult.data;
    const tenant = req.tenant;
    const tenantId = req.tenantId;

    const apiKey = `${trimmedKey}:api`;
    const tokensKey = `${trimmedKey}:tokens`;

    // Check if this idempotency key was ALREADY successfully recorded previously (idempotent replay)
    const existingApiEvent = await getUsageEventByIdempotencyKey(apiKey);
    const existingTokenEvent = await getUsageEventByIdempotencyKey(tokensKey);

    if (existingApiEvent || existingTokenEvent) {
      // Idempotent retry: return previously recorded state without re-evaluating quota or re-inserting
      const tokensUsed = existingTokenEvent ? existingTokenEvent.quantity : token_count;
      return res.status(200).json({
        result: 'generated',
        tokens_used: tokensUsed,
        duplicate: true,
      });
    }

    // 1. Check Quotas BEFORE recording any usage
    const quotaResult = await checkAllQuotas(tenantId, tenant, token_count);

    if (!quotaResult.allowed) {
      const isFreePlan = tenant.plan_name === 'free' || (tenant.price_in_cents === 0);

      if (isFreePlan) {
        // Free plan exhaustion -> HTTP 402 Upgrade Required
        return res.status(402).json({
          error: 'upgrade_required',
          message: 'You have reached your Free plan limit. Upgrade to Pro to continue.',
          used: quotaResult.used,
          limit: quotaResult.limit,
        });
      }

      // Paid / Pro plan exhaustion -> HTTP 429 Quota Exceeded
      return res.status(429).json({
        error: 'quota_exceeded',
        message: quotaResult.reason || 'Quota exceeded for the current billing cycle.',
        used: quotaResult.used,
        limit: quotaResult.limit,
        remaining: 0,
        retry_after: 'resets at start of next calendar month',
      });
    }

    // 2. Quota check passed: Record usage events
    const apiResult = await recordUsage(tenantId, 'api_call', 1, apiKey);
    const tokensResult = await recordUsage(tenantId, 'ai_tokens', token_count, tokensKey);

    const isDuplicate = apiResult.duplicate || tokensResult.duplicate;

    return res.status(200).json({
      result: 'generated',
      tokens_used: token_count,
      duplicate: isDuplicate,
    });
  } catch (error) {
    console.error('Error executing billable generation action:', error);
    return res.status(500).json({
      error: 'Internal server error processing billable action',
    });
  }
});

export default router;
