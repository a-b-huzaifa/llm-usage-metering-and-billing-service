# SaaS LLM Usage Metering and Billing Service

A high-reliability, multi-tenant usage metering and billing backend for AI SaaS applications built with Node.js, Express (ESM), and PostgreSQL. The system meters raw LLM and API token consumption with strict idempotency guarantees, enforces monthly tier quotas before database writes, calculates multi-category token costs (input, cached input discounts, output, reasoning) using integer arithmetic, and synchronizes subscription tiers via a signature-verified, replay-deduplicated webhook pipeline — engineered so that network retries never double-charge customers and quota boundaries are never exceeded.

---

> [!NOTE]
> **Engineering Substitution Note (Self-Built Mock Payment Architecture)**:
> This system uses a self-contained, cryptographically authentic mock payment and signed-event architecture rather than the third-party Stripe API, as Stripe does not support account creation from Pakistan. Rather than treating this as a shortcut, we implemented a full local simulation with identical distributed security and consistency guarantees: local session generation (`POST /checkout/create-session`), HMAC SHA-256 event signing over raw JSON payloads, constant-time signature verification (`crypto.timingSafeEqual`) on raw request bytes (`POST /webhooks/payment-events`), and at-least-once replay deduplication backed by unique PostgreSQL indexes.

---

## Architecture Diagram

```text
+-------------------------------------------------------------------------------+
|                             CLIENT / API CONSUMER                             |
+-------------------------------------------------------------------------------+
       | Bearer JWT                      | Idempotency-Key            | x-webhook-signature
       v                                 v                            v
+------------------+             +------------------+         +------------------+
|  Auth Middleware |             | Billable Action  |         | Webhook Receiver |
|  & Isolation     |             |  POST /generate  |         | (Raw Body Ingest)|
+------------------+             +------------------+         +------------------+
       |                                 |                            |
       | req.tenant                      | Pre-execution Quota Check  | HMAC SHA-256 Timing-Safe
       v                                 v (quotaService.js)          | Verification & Dedup
+---------------------------------------------------+                 v
|               APPLICATION CORE SERVICES           |         +------------------+
| - meterService.js (Unique Key Ingestion)          |         | Plan Sync Engine |
| - costService.js (Integer AI Token Pricing)       | <-------| (Upgrades to Pro)|
| - mockPaymentService.js (Signed Event Generator)  |         +------------------+
+---------------------------------------------------+
       |                                 |                            |
       +---------------------------------+----------------------------+
                                         |
                                         v
+-------------------------------------------------------------------------------+
|                       POSTGRESQL RELATIONAL PERSISTENCE                       |
|  - tenants (UUID, plan_id, credentials)                                       |
|  - plans (Free: 1k calls/100k tokens, Pro: 10k calls/1M tokens)               |
|  - subscriptions (status: active / canceled / past_due)                       |
|  - usage_events (UNIQUE idempotency_key, quantity, event_type)                |
|  - webhook_events (UNIQUE stripe_event_id, processed_at)                      |
+-------------------------------------------------------------------------------+
```

---

## Setup Instructions

### 1. Prerequisites
- Node.js $\ge$ 20.x
- Docker and Docker Compose

### 2. Installation & Database Setup
```bash
# 1. Install dependencies
npm install

# 2. Start PostgreSQL container
docker compose up -d

# 3. Configure environment secrets in .env
# You can generate secure random 32-byte hex keys using:
# node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# Ensure your .env contains:
# DATABASE_URL=postgres://postgres:postgres@localhost:5432/billing
# PORT=3000
# JWT_SECRET=your_jwt_secret_hex
# WEBHOOK_SECRET=your_webhook_secret_hex

# 4. Run database migrations
node migrate.js

# 5. Seed initial plans, demo accounts, and 95% quota baseline
node seed.js

# 6. Start server
npm start
```

### 3. Run Automated Verification Suite
```bash
npm test
```

---

## Full Demo Lifecycle Walkthrough

### 1. Register a Tenant & Obtain JWT
```bash
curl -X POST http://localhost:3000/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Acme AI","email":"acme@example.com","password":"Password123!"}'
```
*Login to get token:*
```bash
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"acme@example.com","password":"Password123!"}'
```
*(Save returned `token` as `TOKEN` environment variable).*

---

### 2. Meter a Billable Action (`POST /generate`)
```bash
curl -X POST http://localhost:3000/generate \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: req_demo_key_001" \
  -d '{"token_count": 1500}'
```
**Response (200 OK):**
```json
{
  "result": "generated",
  "tokens_used": 1500,
  "duplicate": false
}
```

---

### 3. Replay with the Same Idempotency Key (Idempotency Guarantee)
```bash
curl -X POST http://localhost:3000/generate \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: req_demo_key_001" \
  -d '{"token_count": 1500}'
```
**Response (200 OK — Zero new rows inserted):**
```json
{
  "result": "generated",
  "tokens_used": 1500,
  "duplicate": true
}
```

---

### 4. Query Current Billing Period Usage (`GET /usage`)
```bash
curl -X GET http://localhost:3000/usage \
  -H "Authorization: Bearer $TOKEN"
```
**Response (200 OK):**
```json
{
  "period": { "year": 2026, "month": 8 },
  "api_calls": { "used": 1, "limit": 1000, "remaining": 999, "cost_cents": 1 },
  "ai_tokens": { "used": 1500, "limit": 100000, "remaining": 98500, "cost_cents": 3 },
  "total_cost_cents": 4,
  "plan": "free",
  "subscription_status": null
}
```

---

### 5. Quota Exhaustion (`402 Payment Required` on Free Tier)
When a Free tenant reaches 1,000 API calls or 100,000 tokens:
```bash
curl -X POST http://localhost:3000/generate \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: req_demo_key_over_quota" \
  -d '{"token_count": 500}'
```
**Response (402 Payment Required):**
```json
{
  "error": "upgrade_required",
  "message": "You have reached your Free plan limit. Upgrade to Pro to continue.",
  "used": 1000,
  "limit": 1000
}
```

---

### 6. Upgrade to Pro via Mock Checkout & Signed Webhook
*Create Checkout Session:*
```bash
curl -X POST http://localhost:3000/checkout/create-session \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN"
```
*(Returns `{"session_id": "<SESSION_ID>"}`)*

*Complete Checkout (triggers signed webhook internally):*
```bash
curl -X POST http://localhost:3000/checkout/<SESSION_ID>/complete \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN"
```
**Response (200 OK):**
```json
{
  "status": "payment_simulated",
  "webhook_dispatched": true
}
```

*Verify /usage now reflects Pro limits (10,000 calls / 1,000,000 tokens):*
```bash
curl -X GET http://localhost:3000/usage \
  -H "Authorization: Bearer $TOKEN"
```
**Response (200 OK):**
```json
{
  "period": { "year": 2026, "month": 8 },
  "api_calls": { "used": 1000, "limit": 10000, "remaining": 9000, "cost_cents": 1000 },
  "ai_tokens": { "used": 100000, "limit": 1000000, "remaining": 900000, "cost_cents": 200 },
  "total_cost_cents": 1200,
  "plan": "pro",
  "subscription_status": "active"
}
```

---

### 7. Subscription Cancellation & Instant Free Tier Reversion
```bash
curl -X POST http://localhost:3000/subscription/cancel \
  -H "Authorization: Bearer $TOKEN"
```
*Subsequent `GET /usage` immediately reverts limits to Free:*
```json
{
  "plan": "free",
  "subscription_status": "canceled",
  "api_calls": { "limit": 1000, "remaining": 0 },
  "ai_tokens": { "limit": 100000, "remaining": 0 }
}
```

---

### 8. Webhook Security Verification Examples

#### A. Tampered Payload / Invalid Signature Rejection (400 Bad Request)
```bash
curl -X POST http://localhost:3000/webhooks/payment-events \
  -H "Content-Type: application/json" \
  -H "x-webhook-signature: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" \
  -d '{"id":"evt_forged_001","type":"checkout.session.completed","data":{"object":{"tenant_id":"123"}}}'
```
**Response (400 Bad Request):**
```json
{
  "error": "invalid_signature"
}
```

#### B. Duplicate Webhook Replay (200 OK — Ignored)
Sending the same verified event ID twice:
```bash
# First request: 200 OK {"status": "processed"}
# Second request with identical body and signature:
curl -X POST http://localhost:3000/webhooks/payment-events \
  -H "Content-Type: application/json" \
  -H "x-webhook-signature: <VALID_HMAC_SIGNATURE>" \
  -d '<EXACT_RAW_BODY>'
```
**Response (200 OK):**
```json
{
  "status": "duplicate_ignored"
}
```

---

## The Money Rule: Strict Integer Cents

> [!IMPORTANT]
> Floating-point arithmetic (`0.1 + 0.2 === 0.30000000000000004`) introduces catastrophic rounding errors in financial and billing software, leading to cumulative drift and audit failures.

**Architecture Invariants**:
1. **Zero Floats in Database**: The PostgreSQL schema defines `price_in_cents`, `quantity`, and `cost_cents` exclusively as `INTEGER` and `BIGINT`.
2. **Ceiling Rounding in Application Logic**: Sub-cent micro-token costs are computed using pure integer arithmetic with `Math.ceil()` to guarantee that fractions of a cent round up predictably to the nearest integer cent.

---

## System Limitations & Non-Goals

1. **Mock Payment Architecture**: Designed for reproducible local testing and evaluation without external network dependencies or real card processing.
2. **Simplified Invoicing**: Focuses on real-time usage metering, quota enforcement, and tier state synchronization. Automated PDF generation, tax calculations, and invoice reconciliation are left for separate downstream enterprise modules.
3. **Pure Database Persistence**: Zero transient state or in-memory caches — all quotas, usage logs, idempotency records, and subscription states are strictly persisted in PostgreSQL.
4. **Simulated Checkout Pages**: The checkout initiation and completion flow is executed programmatically via API rather than through a browser-hosted payment UI.
