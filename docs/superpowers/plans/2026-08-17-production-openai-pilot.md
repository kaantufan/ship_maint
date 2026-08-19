# Production OpenAI Pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable Neryth's existing OpenAI chat and 1536-dimension RAG embedding features for the controlled first 3–5 production customers without changing application source code or purchasing additional credit.

**Architecture:** Reuse the already validated user-owned OpenAI API key, install it only in the production `.env`, and rebuild the existing exact release SHA so both backend runtime flags and the frontend build flag become active. Keep the provider bounded by conservative concurrency, request, and daily token limits; use the existing deploy backup/rollback and monitor gates.

**Tech Stack:** Docker Compose production runtime, OpenAI `gpt-4o-mini`, OpenAI `text-embedding-3-small` with 1536 dimensions, Neryth exact-SHA deploy/monitor scripts.

## Global Constraints

- Do not purchase credit, change billing settings, or create a new API key.
- Never print, commit, log, or place the OpenAI key in process arguments.
- Preserve the original dirty workspace at `/Users/kaantufan/Desktop/neryth`.
- Deploy only the audit release commit `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` from `codex/customer-pilot-release-20260816`; its sole parent is the already validated customer-pilot release `7541546af92605db35b83a6bbfe84110cda38fdd`.
- Preserve all customer data, Docker volumes, object storage, backups, and Cloudflare state.
- Keep SendGrid disabled and mobile out of scope.
- Roll back the production `.env` and runtime if any provider, build, health, queue, tenant-isolation, or RAG check fails.

---

### Task 1: Validate Existing Provider Access

**Files:**
- Read: `/Users/kaantufan/Desktop/neryth/backend/.env`
- No repository modification.

**Interfaces:**
- Consumes: Existing `OPENAI_API_KEY` from the user-owned local backend environment.
- Produces: Provider evidence for `gpt-4o-mini` and `text-embedding-3-small` without exposing the key.

- [ ] **Step 1: Validate the key and model list**

Run a bounded `GET https://api.openai.com/v1/models` with the key supplied only in the Authorization header.

Expected: HTTP 200 and both exact model IDs present.

- [ ] **Step 2: Validate real chat and embeddings**

Send only synthetic probe text. Request `max_tokens: 5` for chat and `dimensions: 1536` for embeddings.

Expected: chat HTTP 200 with a non-empty answer; embedding HTTP 200 with exactly 1536 finite values.

### Task 2: Atomically Configure Production AI

**Files:**
- Modify remotely: `/home/kaan/neryth/.env`
- Create remotely: `/home/kaan/.local/state/neryth/prod-env-pre-openai-<UTC>.env`

**Interfaces:**
- Consumes: Validated API key over stdin, never argv or shell history.
- Produces: A mode-0600 production configuration and a mode-0600 rollback copy.

- [ ] **Step 1: Verify the current production boundary**

Read only the non-secret settings and confirm:

```text
AI_ENABLED=false
VITE_AI_ENABLED=false
AI_PROVIDER=openai
```

- [ ] **Step 2: Create an exact rollback copy**

Copy the current `.env` to a fresh timestamped path under `/home/kaan/.local/state/neryth/`, require owner `kaan`, mode `0600`, regular file, and SHA-256 readback.

- [ ] **Step 3: Install the OpenAI settings atomically**

Replace or append exactly these keys through a same-directory temporary file and atomic rename:

```dotenv
AI_ENABLED=true
VITE_AI_ENABLED=true
AI_PROVIDER=openai
OPENAI_API_KEY=<stdin-only secret>
OPENAI_CHAT_MODEL=gpt-4o-mini
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIMENSIONS=1536
AI_MAX_CONCURRENT=2
AI_MAX_REQUESTS_PER_MINUTE=20
AI_TOKEN_BUDGET_PER_DAY=100000
```

Expected: `.env` remains owner `kaan`, mode `0600`; secret value is never emitted.

- [ ] **Step 4: Verify Compose resolution without printing secrets**

Run `docker compose -f docker-compose.prod.yml config` with output suppressed, then report only success and the non-secret AI fields.

Expected: Compose config exits 0.

### Task 3: Rebuild the Exact Release and Verify Runtime

**Files:**
- Read remotely: `/home/kaan/neryth/scripts/deploy.sh`
- Runtime mutation: backend, worker, and frontend containers built from exact SHA.

**Interfaces:**
- Consumes: Exact SHA, immutable remote branch, production `.env`, existing backup pipeline.
- Produces: AI-enabled backend/worker and frontend build, or automatic rollback.

- [ ] **Step 1: Deploy the same immutable release SHA**

```bash
./scripts/deploy.sh \
  --branch codex/customer-pilot-release-20260816 \
  --expected-sha 1a0ff96574da53c4a78f268377e821fc3bcb2fdc
```

Expected: off-site predeploy backup, exact remote SHA verification, no-cache images, migrations, health gates, and exact deployed marker all pass.

- [ ] **Step 2: Verify runtime configuration without exposing the key**

Read backend and worker environment booleans/model names only.

Expected: `AI_ENABLED=true`, `AI_PROVIDER=openai`, key-present boolean true, chat and embedding model names exact.

- [ ] **Step 3: Verify frontend feature activation**

Read the current frontend asset and public application route.

Expected: rebuilt asset differs from the AI-disabled build and the public application returns HTTP 200.

### Task 4: Run Production AI Acceptance and Roll Back on Failure

**Files:**
- No persistent synthetic fixture.
- Use existing public API and tenant-safe smoke seams.

**Interfaces:**
- Consumes: AI-enabled exact-SHA runtime.
- Produces: Provider health, chat, embedding/RAG, cost-log, queue, and cleanup evidence.

- [ ] **Step 1: Run provider health through the application runtime**

Expected: OpenAI chat and embedding provider checks pass; embedding dimension is 1536.

- [ ] **Step 2: Run a tenant-scoped synthetic AI request**

Use a synthetic pilot tenant or existing isolated smoke harness. Require authentication, facility scope, successful chat response, exact provider/model telemetry, and no cross-tenant data.

Expected: HTTP success and no tenant/facility isolation regression.

- [ ] **Step 3: Verify cost and queue controls**

Expected: AI cost/usage record exists for the synthetic request; AI-related queues have no failed jobs; effective limits are `2`, `20`, and `100000`.

- [ ] **Step 4: Remove all synthetic state**

Delete only IDs created by this run and verify DB, Redis, embeddings, documents, and queue residues are zero.

- [ ] **Step 5: Run the final production monitor**

Expected: `scripts/monitor.sh` reports all checks passed, exact release SHA remains deployed, and public health is HTTP 200.

- [ ] **Step 6: Roll back if any gate fails**

Restore the exact timestamped `.env`, rebuild the same exact SHA with AI disabled, rerun monitor, and preserve failure evidence. Never leave a partially enabled frontend/backend split.

## Self-Review

- Spec coverage: OpenAI is enabled, no new payment/key is created, secret transport is bounded, frontend/backend/worker move together, RAG dimension remains 1536, exact-SHA and rollback gates are preserved.
- Placeholder scan: The only angle-bracket value is an explicitly stdin-only secret that must never be written into this document or a command line.
- Type consistency: Chat model, embedding model, dimensions, and rate-limit environment names match `backend/src/config/aiConfig.ts` and `docker-compose.prod.yml`.
