/**
 * SaaS LLM Usage Metering & Billing Pricing Configuration
 * 
 * IMPORTANT FINANCIAL RULE:
 * All monetary values are strictly represented as INTEGERS (cents/micro-units).
 * No floating-point numbers are used across billing calculations.
 * 
 * Token Pricing Model (Referenced from Gemini Flash tier structures):
 * - Regular Input Tokens: 2 cents per 1,000 tokens ($0.02 / 1k)
 * - Cached Input Tokens: 1 cent per 1,000 tokens ($0.01 / 1k — 50% discount for cache hits)
 * - Output Tokens: 6 cents per 1,000 tokens ($0.06 / 1k — 3x input cost)
 * - Reasoning Tokens: 6 cents per 1,000 tokens ($0.06 / 1k — identical to output tokens, NEVER free)
 * - API Call Base Fee: 1 cent per API call ($0.01 / call)
 */

export const PRICING = {
  // Base cost per HTTP/API invocation in integer cents
  api_call_cost_cents: 1,

  // Token pricing rates defined per 1,000 tokens in integer cents
  token_pricing: {
    // Standard prompt / input tokens
    input_cost_per_1k_cents: 2,

    // Context-cached input tokens (cheaper than regular input)
    cached_input_cost_per_1k_cents: 1,

    // Generated completion / output tokens
    output_cost_per_1k_cents: 6,

    // Internal reasoning / thinking tokens (billed at full output rate)
    reasoning_cost_per_1k_cents: 6,
  },
};

export default PRICING;
