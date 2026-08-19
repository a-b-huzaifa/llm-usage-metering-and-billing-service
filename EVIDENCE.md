# Capstone Verification Evidence: SaaS LLM Usage Metering & Billing Service

---

## 1. Automated Test Summary Matrix

**Test Execution Command**: `npm test` (`node --test`)  
**Status**: `ALL PASSING (41/41 tests across 8 suites, 0 failures, 0 skipped)`

| Test Suite File | Domain / Focus Area | Tests Passed | Status |
| :--- | :--- | :---: | :---: |
| [`tests/auth.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/auth.test.js) | JWT Authentication, Zod Validation, Password Hashing & Multi-Tenant Isolation | 7 / 7 |  PASS |
| [`tests/metering.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/metering.test.js) | Idempotent Usage Ingestion & PostgreSQL 23505 Unique Violation Trapping (Probe 1) | 4 / 4 |  PASS |
| [`tests/quota.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/quota.test.js) | Quota Boundary Checks: (limit-1), limit, over-limit, 402/429 status codes (Probe 2) | 6 / 6 |  PASS |
| [`tests/pricing.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/pricing.test.js) | AI Token Pricing Rules, Cached Discounts, Reasoning Rates & Strict Integer Cents (Probe 5) | 6 / 6 |  PASS |
| [`tests/usage.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/usage.test.js) | Authenticated Usage Summary Endpoint, Non-Negative Remaining Floor, Monthly Sums | 4 / 4 |  PASS |
| [`tests/mockPayment.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/mockPayment.test.js) | Mock Checkout Session Creation, HMAC SHA-256 Event Envelope Signing & Determinism | 5 / 5 |  PASS |
| [`tests/webhook.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/webhook.test.js) | Raw Body HMAC Verification, Deduplication & Webhook-Driven Plan Synchronization (Probe 4) | 4 / 4 |  PASS |
| [`tests/subscriptionStatus.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/subscriptionStatus.test.js) | Subscription Lifecycle (`active`, `canceled`, `past_due`) & Immediate Free Tier Fallback | 5 / 5 |  PASS |
| **Total** | **Full System Verification** | **41 / 41** | ** 100% PASS** |

---

## 2. Architecture Note: Self-Contained Payment System Substitution

> [!NOTE]
> **Stripe Substitution Note**:
> This project operates without the external `stripe` npm dependency to provide a completely self-contained, reproducible test environment.
> All distributed billing guarantees expected of Stripe are faithfully reproduced with exact cryptographic parity:
> 1. **Mock Checkout**: `POST /checkout/create-session` and `POST /checkout/:session_id/complete` simulate customer checkout lifecycle.
> 2. **Cryptographic Event Signing**: `generateSignedEvent` serializes event envelopes and signs raw body JSON strings with HMAC SHA-256 using `WEBHOOK_SECRET`.
> 3. **Raw Body Ingestion & Timing-Safe Verification**: `POST /webhooks/payment-events` captures raw request bytes via `express.raw()` and verifies signatures using `crypto.timingSafeEqual`.
> 4. **At-Least-Once Delivery Deduplication**: Deduplicated using the `webhook_events` table (`stripe_event_id` unique constraint).

---

## 3. Definition-of-Done Checklist & Verification Evidence

### Item 1: Relational Database Schema & Integer-Only Monetary Representation
- **Requirement**: Schema defines plans, tenants, subscriptions, usage events, and webhook events. Money is strictly stored as integers (cents) — no float columns.
- **Evidence (Direct PostgreSQL Column Schema Query)**:
```text
5. FLOAT/REAL/NUMERIC COLUMNS (Expect 0 rows):
┌─────────┐
│ (index) │
├─────────┤
└─────────┘
```
- **DDL Header**: [`migrations/001_init.sql`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/migrations/001_init.sql#L1-L10) documents strict integer constraint.

---

### Item 2: Multi-Tenant JWT Authentication & Data Isolation
- **Requirement**: Protected routes require valid JWT tokens. Cross-tenant data access is strictly prohibited.
- **Evidence ([`tests/auth.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/auth.test.js))**:
```text
▶ Auth & Tenant Isolation Test Suite
  ✔ 1. POST /auth/register creates a new tenant assigned to the Free plan (341ms)
  ✔ 2. POST /auth/login returns a valid JWT for correct credentials (182ms)
  ✔ 3. POST /auth/login with wrong password returns 401 with generic error (never 500) (84ms)
  ✔ 4. POST /auth/login with non-existent email returns 401 with generic error (no enumeration) (7ms)
  ✔ 5. Accessing protected route without Authorization header returns 401 (6ms)
  ✔ 6. Accessing protected route with invalid/malformed token returns 401 (never 500) (11ms)
  ✔ 7. Tenant Isolation: Tenant A's token strictly scopes data to Tenant A and cannot access Tenant B's context (187ms)
```

---

### Item 3: Idempotent Usage Metering (Probe 1)
- **Requirement**: Duplicate usage requests with identical `Idempotency-Key` headers must create exactly one set of database rows and return `duplicate: true` on replays.
- **Evidence ([`tests/metering.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/metering.test.js))**:
```text
▶ Stage 3: Idempotent Usage Metering Test Suite (Probe 1 Evidence)
  ✔ 1. Missing Idempotency-Key header returns HTTP 400 with clear error message (18ms)
  ✔ 2. POST /generate creates exactly one usage_events row per event type on first call (31ms)
  ✔ 3. Retrying POST /generate with the SAME Idempotency-Key creates NO new rows and returns duplicate: true (22ms)
  ✔ 4. POST /generate with a DIFFERENT Idempotency-Key creates new rows and increases total count (21ms)
```
- **Direct Database Proof**:
  - Initial call with key `k1`: 2 rows created (`api_call` + `ai_tokens`), response: `{ "result": "generated", "tokens_used": 1500, "duplicate": false }`.
  - Replay with key `k1`: 0 new rows created (total rows remains 2), response: `{ "result": "generated", "tokens_used": 1500, "duplicate": true }`.

---

### Item 4: Pre-Execution Quota Enforcement & Boundary Handling (Probe 2)
- **Requirement**: Quotas are evaluated before writing to the database. Rejection returns `402 Payment Required` (Free) or `429 Too Many Requests` (Pro) with zero rows written.
- **Evidence ([`tests/quota.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/quota.test.js))**:
```text
▶ Stage 4: Quota Enforcement & Boundary Test Suite (Probe 2 Evidence)
  ✔ 1. Free Tenant with usage well below limit: 200 OK and usage event recorded (167ms)
  ✔ 2. Free Tenant at exactly (limit - 1) API calls: 200 OK and usage recorded (22ms)
  ✔ 3. Free Tenant at exactly the limit (1000/1000): Rejects with HTTP 402, no new row created (16ms)
  ✔ 4. Free Tenant one over the limit: Same rejection (402), no new row created (18ms)
  ✔ 5. Pro Tenant at quota limit: Rejects with HTTP 429 Too Many Requests, no new row created (16ms)
  ✔ 6. Token limit boundary: Token exhaustion also triggers quota rejection (127ms)
```
- **Boundary Response Payloads**:
  - Free Tier Exhausted:
    ```json
    { "error": "upgrade_required", "message": "You have reached your Free plan limit. Upgrade to Pro to continue.", "used": 1000, "limit": 1000 }
    ```
  - Pro Tier Exhausted:
    ```json
    { "error": "quota_exceeded", "message": "Monthly quota exceeded for API calls...", "used": 10000, "limit": 10000, "remaining": 0, "retry_after": "resets at start of next calendar month" }
    ```

---

### Item 5: AI Token Cost Calculation Rules & Pinned Ground Truth (Probe 5)
- **Requirement**: Separate calculations for input, cached input (discounted), output, and reasoning (equal to output). Strict integer cents.
- **Evidence ([`tests/pricing.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/pricing.test.js))**:
```text
▶ Stage 5: AI Token & Usage Cost Calculation Test Suite (Probe 5 Ground Truth)
  ✔ 1. Standard Input + Output Tokens Cost Calculation (2ms) -> 1,000 in + 500 out = 5 cents
  ✔ 2. Cached Input Tokens Cost Calculation (0.6ms) -> 1,000 cached = 1 cent (cheaper than standard input)
  ✔ 3. Reasoning Tokens Cost Calculation (0.3ms) -> 500 out + 500 reasoning = 6 cents (reasoning billed at full output rate)
  ✔ 4. Mixed Multi-Category Token Cost Calculation (0.3ms) -> 1000 in, 500 cached, 1000 out, 200 reasoning = 10 cents
  ✔ 5. API Call Cost Calculation (0.3ms) -> 42 calls = 42 cents
  ✔ 6. Monthly Aggregate Calculation Returns Strict Integer Cents (142ms)
```

---

### Item 6: Current Usage & Cost Endpoint (`GET /usage`)
- **Requirement**: Returns current billing period usage, plan limits, non-negative remaining capacity, and cost in integer cents.
- **Evidence ([`tests/usage.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/usage.test.js))**:
```text
▶ Stage 6: GET /usage Endpoint Test Suite
  ✔ 1. GET /usage without token returns HTTP 401 Unauthorized (187ms)
  ✔ 2. GET /usage for a fresh tenant returns zeros with correct plan limits (33ms)
  ✔ 3. GET /usage for seeded Free tenant returns correct used/remaining/cost values matching costService (21ms)
  ✔ 4. remaining never goes below 0 even when tenant has exceeded limits (12ms)
```
- **Seeded Free Tenant Response**:
```json
{
  "period": { "year": 2026, "month": 8 },
  "api_calls": { "used": 950, "limit": 1000, "remaining": 50, "cost_cents": 950 },
  "ai_tokens": { "used": 95000, "limit": 100000, "remaining": 5000, "cost_cents": 190 },
  "total_cost_cents": 1140,
  "plan": "free",
  "subscription_status": null
}
```

---

### Item 7: Webhook Signature Verification, Deduplication & Plan Sync (Probe 4)
- **Requirement**: Ingests raw payload, verifies timing-safe HMAC SHA-256 signature, deduplicates duplicate events, and upgrades plan to Pro on `checkout.session.completed`.
- **Evidence ([`tests/webhook.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/webhook.test.js))**:
```text
▶ Stage 8: Webhook Receiver, Signature Verification & Plan Sync (Probe 4 Evidence)
  ✔ 1. Valid signature + new event -> 200 processed, tenant plan flips to Pro in database (68ms)
  ✔ 2. Invalid signature (tampered body) -> 400 invalid_signature, tenant plan remains unchanged (15ms)
  ✔ 3. Valid signature + duplicate event id -> 200 duplicate_ignored, plan not re-processed / no duplicate subscription (29ms)
  ✔ 4. Full Local Loop: POST /checkout/create-session -> POST /checkout/:id/complete -> Webhook Sync -> GET /usage returns Pro limits (160ms)
```

---

### Item 8: Dynamic Subscription Status & Free Plan Fallback
- **Requirement**: Canceled or past-due subscriptions immediately revert effective limits to the Free plan.
- **Evidence ([`tests/subscriptionStatus.test.js`](file:///d:/FlyRank%20Internship/FlyRank%20Capstone%20LLM%20Usage%20Metering%20and%20Billing%20Service/tests/subscriptionStatus.test.js))**:
```text
▶ Stage 9: Dynamic Subscription Status & Plan Fallback Test Suite
  ✔ 1. A tenant with an active Pro subscription gets Pro limits (10,000 api_calls) in /usage (111ms)
  ✔ 2. A tenant with a canceled subscription falls back to Free limits even if plan_id points to Pro (23ms)
  ✔ 3. A tenant with past_due subscription status also falls back to Free limits (17ms)
  ✔ 4. POST /subscription/cancel updates status to canceled and immediately reverts limits in /usage (43ms)
  ✔ 5. Quota check on /generate strictly enforces Free quota limits for canceled Pro tenants (51ms)
```
