import test, { describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { PRICING } from '../src/config/pricing.js';
import {
  calculateTokenCost,
  calculateApiCallCost,
  calculateMonthlyTotal,
} from '../src/services/costService.js';
import { pool } from '../src/db.js';

describe('Stage 5: AI Token & Usage Cost Calculation Test Suite (Probe 5 Ground Truth)', () => {
  after(async () => {
    await pool.end();
  });
  test('1. Standard Input + Output Tokens Cost Calculation', () => {
    // Pricing Reference:
    // - Input: 2 cents / 1k tokens
    // - Output: 6 cents / 1k tokens
    // Calculation:
    // - Input: (1000 tokens * 2 cents/1k) = 2000 milli-cents = 2 cents
    // - Output: (500 tokens * 6 cents/1k) = 3000 milli-cents = 3 cents
    // Expected Total: 2 + 3 = 5 cents
    const cost = calculateTokenCost({
      inputTokens: 1000,
      cachedInputTokens: 0,
      outputTokens: 500,
      reasoningTokens: 0,
    });

    assert.strictEqual(Number.isInteger(cost), true, 'Result must be an integer');
    assert.strictEqual(cost, 5, 'Expected 1000 input + 500 output tokens to cost exactly 5 cents');
  });

  test('2. Cached Input Tokens Cost Calculation (Must be strictly cheaper than standard input)', () => {
    // Pricing Reference:
    // - Standard Input: 2 cents / 1k tokens
    // - Cached Input: 1 cent / 1k tokens (50% discount)
    // Calculation:
    // - 1000 cached input tokens = (1000 * 1 cent/1k) = 1000 milli-cents = 1 cent
    // Comparison:
    // - 1000 regular input tokens = 2 cents
    // Expected Total: 1 cent (strictly less than standard input)
    const cachedCost = calculateTokenCost({
      inputTokens: 0,
      cachedInputTokens: 1000,
      outputTokens: 0,
      reasoningTokens: 0,
    });

    const standardInputCost = calculateTokenCost({
      inputTokens: 1000,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    });

    assert.strictEqual(Number.isInteger(cachedCost), true);
    assert.strictEqual(cachedCost, 1, 'Expected 1000 cached input tokens to cost exactly 1 cent');
    assert.ok(cachedCost < standardInputCost, 'Cached input tokens must be cheaper than standard input tokens');
  });

  test('3. Reasoning Tokens Cost Calculation (Billed at full output rate, NEVER free)', () => {
    // Pricing Reference:
    // - Output: 6 cents / 1k tokens
    // - Reasoning: 6 cents / 1k tokens (identical to output)
    // Calculation:
    // - Output: (500 tokens * 6 cents/1k) = 3000 milli-cents = 3 cents
    // - Reasoning: (500 tokens * 6 cents/1k) = 3000 milli-cents = 3 cents
    // Expected Total: 3 + 3 = 6 cents
    const cost = calculateTokenCost({
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 500,
      reasoningTokens: 500,
    });

    assert.strictEqual(Number.isInteger(cost), true);
    assert.strictEqual(cost, 6, 'Expected 500 output + 500 reasoning tokens to cost exactly 6 cents');
  });

  test('4. Mixed Multi-Category Token Cost Calculation (Input + Cached + Output + Reasoning)', () => {
    // Pricing Reference:
    // - Input: 2 cents / 1k
    // - Cached Input: 1 cent / 1k
    // - Output: 6 cents / 1k
    // - Reasoning: 6 cents / 1k
    // Calculation:
    // - Input: 1000 * 2 = 2000 milli-cents (2.0 cents)
    // - Cached: 500 * 1 = 500 milli-cents (0.5 cents)
    // - Output: 1000 * 6 = 6000 milli-cents (6.0 cents)
    // - Reasoning: 200 * 6 = 1200 milli-cents (1.2 cents)
    // Total Subcents = 2000 + 500 + 6000 + 1200 = 9700 milli-cents (9.7 cents)
    // Ceiling Rounding to Integer Cents: Math.ceil(9700 / 1000) = 10 cents
    const cost = calculateTokenCost({
      inputTokens: 1000,
      cachedInputTokens: 500,
      outputTokens: 1000,
      reasoningTokens: 200,
    });

    assert.strictEqual(Number.isInteger(cost), true);
    assert.strictEqual(cost, 10, 'Expected mixed batch (9.7 cents unrounded) to ceiling-round to 10 integer cents');
  });

  test('5. API Call Cost Calculation', () => {
    // Pricing Reference: 1 cent per API call
    const cost = calculateApiCallCost(42);
    assert.strictEqual(Number.isInteger(cost), true);
    assert.strictEqual(cost, 42, 'Expected 42 API calls to cost 42 cents');
  });

  test('6. Monthly Aggregate Calculation Returns Strict Integer Cents', async () => {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;

    // Look up Pro demo tenant
    const tenantRes = await pool.query("SELECT id FROM tenants WHERE email = 'pro-tenant@example.com'");
    if (tenantRes.rows.length > 0) {
      const tenantId = tenantRes.rows[0].id;
      const monthlyTotal = await calculateMonthlyTotal(tenantId, year, month);

      assert.strictEqual(Number.isInteger(monthlyTotal.api_call_cost_cents), true);
      assert.strictEqual(Number.isInteger(monthlyTotal.token_cost_cents), true);
      assert.strictEqual(Number.isInteger(monthlyTotal.total_cost_cents), true);
      assert.strictEqual(
        monthlyTotal.total_cost_cents,
        monthlyTotal.api_call_cost_cents + monthlyTotal.token_cost_cents
      );
    }
  });
});
