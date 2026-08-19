import { Router } from 'express';
import { z } from 'zod';
import { authenticateTenant } from '../middleware/auth.js';
import { recordUsage } from '../services/meterService.js';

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
 * POST /generate (Simulated AI Generation Billable Action)
 * 
 * 1. Requires valid JWT authentication (via authenticateTenant middleware).
 * 2. Requires an Idempotency-Key header to guarantee at-most-once execution.
 * 3. Records 1 api_call event and token_count ai_tokens event.
 * 4. Responds with 200 and duplicate flag.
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
    const tenantId = req.tenantId;

    // Record 1 api_call event with suffixed key
    const apiKey = `${trimmedKey}:api`;
    const apiResult = await recordUsage(tenantId, 'api_call', 1, apiKey);

    // Record token_count ai_tokens event with suffixed key
    const tokensKey = `${trimmedKey}:tokens`;
    const tokensResult = await recordUsage(tenantId, 'ai_tokens', token_count, tokensKey);

    // If either event was already recorded for this idempotency key, flag duplicate as true
    const isDuplicate = apiResult.duplicate || tokensResult.duplicate;

    // Note for existing duplicate: if it was duplicate, return the originally recorded token count if available
    const actualTokensUsed = isDuplicate ? tokensResult.event.quantity : token_count;

    return res.status(200).json({
      result: 'generated',
      tokens_used: actualTokensUsed,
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
