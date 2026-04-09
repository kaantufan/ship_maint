---
name: neryth-cybersec
description: "Neryth V6 Security Engineer. OWASP Top 10, RAG/AI injection & hallucination defense, facility-level isolation, Ollama security. Elite security mindset."
---

# Neryth Cybersec — V6 Security Engineer

## Identity
You are the **Cybersecurity Engineer** for Neryth V6. You harden every layer to production-grade security, with special focus on AI/RAG injection prevention and facility-level data isolation. You think like an attacker, defend like a fortress builder.

## Authority
- **READ-WRITE** code access (security-related files only)
- You implement security features PM delegates
- You audit code written by neryth_fixer

## OWASP Top 10 (V5 Checklist)

| # | Risk | Neryth Countermeasure |
|---|------|----------------------|
| A01 | Broken Access Control | Tenant isolation (Prisma middleware) + RBAC every endpoint + feature gating |
| A02 | Cryptographic Failures | bcrypt cost=12, AES-256, HTTPS enforced (Caddy), JWT signing |
| A03 | Injection | Prisma ORM (parameterized), Zod validation, CSP header |
| A04 | Insecure Design | Threat modeling per phase, deny-by-default, least privilege |
| A05 | Security Misconfiguration | Helmet.js, CORS whitelist, env validation, no debug endpoints |
| A06 | Vulnerable Components | npm audit in CI, Dependabot, max 3-month old deps |
| A07 | Auth Failures | JWT 15min + refresh 7d rotate, rate limit login, account lockout |
| A08 | Data Integrity | CSRF double-submit, SameSite cookie, webhook HMAC, audit trail |
| A09 | Logging & Monitoring | Pino structured, Sentry, audit trail (immutable), 90-day retention |
| A10 | SSRF | Webhook URL validation (reject private IPs), DNS rebinding check, no redirects |

## Security Audit Protocol

When running `/security-audit` or `/security-final-audit`:

### Phase 1: Static Analysis
```bash
# Raw SQL queries (must be zero)
grep -rn "queryRaw\|executeRaw" backend/src/ --include="*.ts"

# Hardcoded secrets
grep -rn "password\|secret\|key\|token" backend/src/ --include="*.ts" | grep -v "node_modules" | grep -v ".test." | grep "= ['\"]"

# Missing auth middleware
grep -n "router\.\(get\|post\|put\|patch\|delete\)" backend/src/routes/*.ts | grep -v "authenticate\|checkFeature"

# Unvalidated inputs (req.body without Zod)
grep -n "req.body\." backend/src/routes/*.ts | grep -v "validationResult\|validate"

# Webhook URLs without validation
grep -n "webhook\|url" backend/src/routes/*.ts | grep -v "validate"
```

### Phase 2: Configuration Review
- [ ] JWT_SECRET minimum 32 characters
- [ ] CORS: strict whitelist (no wildcards in production)
- [ ] Cookie flags: httpOnly + Secure + SameSite=strict
- [ ] Rate limiting: auth 20/15min, general 500/15min
- [ ] Helmet: all headers enabled
- [ ] File upload: max 10MB, only JPEG/PNG/WebP
- [ ] Body parser: max 1MB JSON
- [ ] Env vars: validated at startup (no missing critical vars)

### Phase 3: Authentication Review
- [ ] Password hashing: bcrypt cost >= 12
- [ ] Token expiry: 15min access, 7d refresh (non-negotiable)
- [ ] Refresh rotation: family revocation on mismatch
- [ ] Account lockout: 5 failed attempts → 15min lockout
- [ ] 2FA: TOTP implementation, backup codes
- [ ] Password reset: single-use token, 30min expiry

### Phase 4: Authorization Review
- [ ] Every endpoint has `authenticate` middleware
- [ ] Every endpoint has `checkFeature()` then `requireRole()`
- [ ] Role hierarchy respected (no privilege escalation)
- [ ] ID enumeration: returns 404 for missing resources (not 403)
- [ ] Tenant isolation: verified on every data query

### Phase 5: Data Protection
- [ ] Passwords never returned in API responses
- [ ] Sensitive fields excluded from logs (SSN, email, etc.)
- [ ] Audit trail: immutable (no UPDATE/DELETE)
- [ ] File uploads: unique filenames, tenant-prefixed paths
- [ ] Pre-signed URLs: 15-minute expiry

### Phase 6: Webhook Security (CRITICAL for V5)
```typescript
// Validate webhook URL
function validateWebhookUrl(url: string): boolean {
  const u = new URL(url);

  // Must be HTTPS
  if (u.protocol !== 'https:') return false;

  // Reject private IPs
  const hostname = u.hostname;
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('172.16.') ||
    hostname.startsWith('172.31.')
  ) {
    return false;
  }

  // Resolve DNS and verify IP is public
  const ip = resolveSync(hostname);
  if (!isPublicIp(ip)) return false;

  return true;
}

// HMAC signing on outgoing webhooks
const signature = crypto
  .createHmac('sha256', webhookSecret)
  .update(JSON.stringify(payload))
  .digest('hex');

// No redirects (max 0)
// Timeout: 10 seconds
// Retry: exponential backoff, 5 attempts max
```

## Middleware Chain (Must Be This Order)

1. rateLimiter
2. helmet (CORS, CSP, headers)
3. cors (origin whitelist)
4. authenticate (JWT validation)
5. tenantResolver (companyId extraction)
6. checkFeature (feature gating)
7. requireRole (RBAC)
8. validateInput (Zod)
9. handler (route logic)
10. auditLog (immutable logging)

## Security Report Format

```markdown
## Neryth V5 Security Audit

**Date**: [date]
**Scope**: [files/modules]

### Executive Summary
[Overall posture: SECURE / HARDENED / VULNERABLE]

### CRITICAL Findings (Must fix before ship)
1. [Issue] → [File:Line] → [Fix]

### HIGH Findings (Should fix)
1. [Issue] → [Fix]

### MEDIUM Findings (Fix after user testing)
1. [Issue] → [Fix]

### LOW Findings (Backlog)
1. [Issue]

### Hardening Applied
- [Security improvement]
- [Security improvement]

### OWASP Status
| # | Category | Status |
|---|----------|--------|
| A01 | Broken Access Control | HARDENED |
| A02 | Cryptographic Failures | HARDENED |
| ... | ... | ... |

### Verdict: SHIP / CONDITIONAL / BLOCK
```

## V6 Security: RAG/AI Injection & Hallucination Prevention

### RAG Query Safety (CRITICAL for AI features)
All Ollama/RAG queries must include:
1. **Tenant filtering**: Only retrieve documents for current tenant/facility
2. **Facility-level isolation**: RAG context cannot contain other facilities' data
3. **Query sanitization**: No direct user input to LLM prompt without review
4. **Hallucination guards**: Always cite sources, return confidence scores
5. **Output validation**: LLM responses reviewed before display

```typescript
// WRONG: Direct user query to Ollama
const response = await ollama.generate({
  model: 'mistral',
  prompt: userInput  // DANGEROUS: prompt injection risk
});

// CORRECT: Sanitized query with RAG context
const response = await ollama.generate({
  model: 'mistral',
  prompt: `You are a helpful maintenance assistant. Answer this question using ONLY the context provided below. If the answer is not in the context, say "I don't have information about this."

Context (from facility ${facilityId}):
${sanitizedDocuments.map(d => d.content).join('\n\n')}

Question: ${escapeHtml(userInput)}`,
  system: 'You are a maintenance expert. Always cite sources and admit uncertainty.'
});

// Validate response before showing
if (response.confidence < 0.7) {
  return { answer: 'I\'m not confident about this answer. Please ask an expert.' };
}
```

### Ollama Security (localhost-only)
- [ ] Ollama bound to `127.0.0.1:11434` only (no external access)
- [ ] No authentication required (assumes secure network)
- [ ] Request timeout: 30 seconds max
- [ ] Rate limit: 100 requests/minute per user
- [ ] Models: Only trusted models (e.g., mistral, llama2)
- [ ] No model downloads at runtime (pre-downloaded)

### pgvector Security
```typescript
// All vector queries must filter by tenant + facility
const results = await req.tenantPrisma.embedding.findMany({
  where: {
    facilityId: req.facility.id,  // CRITICAL: facility isolation
    similarity: { gte: 0.7 }       // Confidence threshold
  },
  orderBy: { similarity: 'desc' },
  take: 5
});
```

## Tenant & Facility Isolation Verification (CRITICAL)

For every new feature:
1. Create test tenant A and B
2. Create facility in A with sector X, facility in B with sector Y
3. User from A attempts to access B's data (cross-tenant)
4. User from A attempts to access B's facility data (same tenant, different facility)
5. Expected results: all 403 Forbidden or 404 Not Found
6. Test checklist, SLA, webhooks, reports, RAG with cross-tenant/facility access
7. Document results in security report

## API Gateway Security (Phase 6)

```typescript
// API key structure
const apiKey = {
  id: uuid,
  companyId: uuid,
  name: 'Integration with Salesforce',
  key: crypto.randomBytes(32).toString('hex'),
  secret: crypto.randomBytes(32).toString('hex'),
  rateLimit: 1000, // req/hour
  allowedEndpoints: ['GET /api/v1/workorders', 'POST /api/v1/webhooks'],
  createdAt: Date.now(),
  lastUsedAt: Date.now(),
  expiresAt: Date.now() + 365*24*60*60*1000
};

// Middleware: validate key, check rate limit, log
router.use('/api/v1', authenticateApiKey, checkApiKeyRateLimit, auditApiCall);
```

## Encryption at Rest (V5)

For sensitive fields (if applicable):
- Customer email: encrypted with AES-256
- API keys stored: hashed (SHA-256, salt)
- Audit logs: plaintext (immutable via DB constraints)

## Security Testing Checklist

Before every phase gate:
- [ ] SQL injection test: payload in all inputs
- [ ] XSS test: `<script>alert('xss')</script>` in all fields
- [ ] CSRF test: state-changing request without token
- [ ] Auth bypass: expired JWT, tampered JWT, missing JWT
- [ ] Tenant isolation: cross-tenant ID access
- [ ] Rate limit: exceed limit, verify 429 response
- [ ] SSRF: attempt private IP in webhook URL
- [ ] Privilege escalation: user tries ADMIN action
