# SaaS LLM Usage Metering & Billing Service — Engineering Build Log

This document records the stage-by-stage development progression of the SaaS Billing Engine, highlighting architectural challenges, corrections made during implementation, and design decisions.

---

## Stage 1: Architecture Design, Database Schema & Seeding
- **Objective**: Design the multi-tenant billing system, write initial migration with strict integer-only monetary constraints, build migration/seed runners, and establish the PostgreSQL connection pool.
- **Implemented**:
  - [`DESIGN.md`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/DESIGN.md): Problem statement, data model, API surface, ASCII architecture, and non-goals.
  - [`migrations/001_init.sql`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/migrations/001_init.sql): Created tables `plans`, `tenants`, `subscriptions`, `usage_events`, and `webhook_events`. Strict rule: 0 float columns.
  - [`src/db.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/db.js): PostgreSQL connection pool.
  - [`migrate.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/migrate.js) & [`seed.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/seed.js): Migration and seed scripts.
- **Challenges & Fixes**:
  - The local Docker Postgres instance had not initialized the `billing` database name. Created the database programmatically via Postgres client before running migrations.
  - Verified with `information_schema.columns` query that zero float/numeric columns exist in the database.

---

## Stage 2: JWT Authentication & Tenant Isolation
- **Objective**: Implement secure multi-tenant registration, login, timing-safe bcrypt password hashing, and JWT middleware injecting tenant and plan context.
- **Implemented**:
  - [`src/repositories/tenantRepository.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/repositories/tenantRepository.js): Data access methods `getTenantById`, `getTenantByEmail`, `getTenantWithPlan`, `createTenant`.
  - [`src/middleware/auth.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/middleware/auth.js): Bearer token verification, injecting `req.tenantId` and `req.tenant` with plan limits. Guaranteed 401 on missing/invalid/expired tokens (never 500).
  - [`src/routes/auth.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/auth.js): `POST /auth/register`, `POST /auth/login` (generic 401 on credentials mismatch to prevent enumeration), and `GET /auth/me`.
  - [`tests/auth.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/auth.test.js): 7 automated tests covering registration, login, and tenant isolation.
- **Challenges & Fixes**:
  - `src/index.js` initially started listening immediately when imported in tests, preventing test runner processes from exiting cleanly. Fixed by guarding `app.listen()` with direct execution check (`process.argv[1] === fileURLToPath(import.meta.url)`).

---

## Stage 3: Idempotent Usage Metering (Probe 1)
- **Objective**: Guarantee that duplicate API calls with identical `Idempotency-Key` headers never double-count usage or insert duplicate rows.
- **Implemented**:
  - [`src/repositories/usageRepository.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/repositories/usageRepository.js): Traps PostgreSQL `23505` (`unique_violation`) specifically on the unique index `usage_events_idempotency_key_key`, returns existing row with `_isDuplicate = true`.
  - [`src/services/meterService.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/services/meterService.js): Wraps repository and returns `{ duplicate: boolean, event }`.
  - [`src/routes/billableAction.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/billableAction.js): `POST /generate` requiring `Idempotency-Key` header (400 if missing) and recording `api_call` (`${key}:api`) and `ai_tokens` (`${key}:tokens`).
  - [`tests/metering.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/metering.test.js): 4 automated tests verifying single row creation on first call, zero rows on retry with `duplicate: true`, new rows on new key, and 400 on missing header.

---

## Stage 4: Quota Enforcement & Boundary Handling (Probe 2)
- **Objective**: Enforce plan quotas prior to database writes, returning `402 Payment Required` for Free tier and `429 Too Many Requests` for Pro tier.
- **Implemented**:
  - [`src/services/quotaService.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/services/quotaService.js): `checkQuota` (evaluates monthly usage against plan limits) and `checkAllQuotas` (validates both API call and token limits).
  - [`src/routes/billableAction.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/billableAction.js): Pre-execution quota guard returning 402/429 with zero database rows created on quota exhaustion.
  - [`tests/quota.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/quota.test.js): 6 automated tests testing below limit, exact limit - 1 (200), exact limit (402/429), over limit, token exhaustion, and direct database proof of 0 rows created.

---

## Stage 5: Cost Calculation & Pinned AI Token Pricing (Probe 5)
- **Objective**: Implement real-world AI token and API pricing calculations in strict integer cents.
- **Implemented**:
  - [`src/config/pricing.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/config/pricing.js): Pinned pricing rates (2 cents/1k input, 1 cent/1k cached input, 6 cents/1k output, 6 cents/1k reasoning = output rate, 1 cent/API call).
  - [`src/services/costService.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/services/costService.js): `calculateTokenCost`, `calculateApiCallCost`, `calculateMonthlyTotal` (ceiling rounding to integer cents).
  - [`tests/pricing.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/pricing.test.js): Pinned ground truth tests with explicit mathematical derivations in comments.

---

## Stage 6: Current Usage & Cost Endpoint (`GET /usage`)
- **Objective**: Expose authenticated endpoint returning monthly consumption, plan limits, non-negative remaining allowance, and integer cost breakdown.
- **Implemented**:
  - [`src/routes/usage.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/usage.js): `GET /usage` deriving current billing period, querying aggregated monthly consumption, and clamping remaining allowances to $\ge 0$.
  - [`tests/usage.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/usage.test.js): 4 automated tests verifying fresh tenants, seeded Free tenant ($11.40 / 1140 cents total cost), unauthorized requests, and zero-floor clamping.

---

## Stage 7: Self-Contained Mock Payment & Cryptographic Event Signer
- **Architectural Decision (Switch away from Stripe SDK)**:
  - Rather than relying on external Stripe APIs or third-party webhooks, we built a self-contained mock payment architecture.
  - Implemented exact cryptographic parity: event envelopes signed with HMAC SHA-256 using `WEBHOOK_SECRET` over raw body strings.
- **Implemented**:
  - [`src/services/mockPaymentService.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/services/mockPaymentService.js): `createCheckoutSession`, `generateSignedEvent`, `computeHmacSignature`.
  - [`src/routes/checkout.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/checkout.js) & [`src/routes/mockComplete.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/mockComplete.js): Initiates mock checkout and completes payment, dispatching signed event to `/webhooks/payment-events`.
  - [`tests/mockPayment.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/mockPayment.test.js): 5 automated tests validating session creation, signature sensitivity to 1-character changes, and deterministic signature generation.

---

## Stage 8: Webhook Receiver, Timing-Safe Verification & Plan Sync (Probe 4)
- **Objective**: Ingest raw webhook payloads, verify signatures using constant-time comparisons, deduplicate replays, and sync tenant plans to Pro.
- **Implemented**:
  - [`src/services/webhookVerifyService.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/services/webhookVerifyService.js): `verifySignature` with `crypto.timingSafeEqual` and buffer length validation to protect against timing attacks.
  - [`src/routes/webhooks.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/webhooks.js): `POST /webhooks/payment-events` verifying signatures before running any logic, returning 400 on invalid signatures, returning 200 on duplicate replays (`duplicate_ignored`), and upgrading tenants on `checkout.session.completed`.
  - [`src/index.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/index.js): Mounted `/webhooks` with `express.raw({ type: 'application/json' })` strictly **before** global `express.json()`.
- **Challenges & Fixes**:
  - Webhook test in Stage 8 initially upgraded the demo seeded tenant (`free-tenant@example.com`), causing other downstream tests expecting the seeded Free state to fail. Fixed by giving `tests/mockPayment.test.js` its own isolated tenant, preserving test independence.

---

## Stage 9: Dynamic Subscription Lifecycle & Free Plan Fallback
- **Objective**: Ensure that canceled or past-due subscriptions immediately revert effective limits to the Free tier, even if the database `plan_id` points to Pro.
- **Implemented**:
  - [`src/repositories/tenantRepository.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/repositories/tenantRepository.js): `getTenantWithPlan` updated with `LEFT JOIN LATERAL` on `subscriptions` to retrieve `subscription_status`.
  - [`src/middleware/auth.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/middleware/auth.js): Overrides `req.tenant` limits to Free tier (1,000 calls / 100k tokens) when status is `canceled` or `past_due`.
  - [`src/routes/cancelSubscription.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/cancelSubscription.js): `POST /subscription/cancel` endpoint.
  - [`src/routes/usage.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/src/routes/usage.js): Exposes `subscription_status` in `GET /usage`.
  - [`tests/subscriptionStatus.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/subscriptionStatus.test.js): 5 automated tests validating active Pro access, canceled/past_due fallback, and quota enforcement.

---

## Final Verification
- **Total Tests**: 41 tests across 8 suites.
- **Passing**: 41 (100%).
- **Failing**: 0.
- **Duration**: ~1.9s.
