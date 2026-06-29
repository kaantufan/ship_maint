export const meta = {
  name: 'security-bug-codebase-check',
  description: 'Security-Bug-Codebase Check — research-calibrated, multi-agent security + bug audit for Neryth (Express/Prisma/JWT/React/LangChain). Maps attack surface, pulls OSS best-practice checklists, fans out finders across 12 dimensions, adversarially verifies each finding, and synthesizes a ranked, fix-ready report.',
  whenToUse: 'Find real bugs and security breaches in the Neryth codebase and get concrete fixes. Run before a release, after a big merge, or whenever you want an exhaustive audit.',
  phases: [
    { title: 'Recon', detail: 'Map routes/middleware/services/AI/prisma + run npm audit / tsc / eslint / verify:security' },
    { title: 'Research', detail: 'GitHub OSS: semgrep & CodeQL rule categories, OWASP Web/API/LLM, multi-tenant SaaS isolation, Express/Prisma/JWT CVEs, Claude security skill/agent patterns' },
    { title: 'Audit', detail: '12 finder dimensions (10 security + 2 bug families) read the real code and report findings' },
    { title: 'Verify', detail: 'Each finding gets adversarial refute-by-default verification with file:line evidence' },
    { title: 'Synthesize', detail: 'Dedup, severity-rank, correlate themes, completeness critic' },
  ],
}

// ---------------------------------------------------------------------------
// Config (parameterizable via args)
//   args = { mode?: 'full' | 'security' | 'bugs', verifyStrong?: number, paths?: string[] }
// ---------------------------------------------------------------------------
const cfg = (args && typeof args === 'object') ? args : {}
const MODE = cfg.mode || 'full'
const ROOT = 'C:/Users/kaant/Desktop/Personal/gemi_maintaince'
const base = (p) => String(p || '').split(/[\\/]/).pop()
const slim = (f) => ({
  title: f.title, severity: f.severity, category: f.category, file: f.file,
  line: f.line, description: f.description, impact: f.impact, fix: f.fix,
  confidence: f.confidence, dimension: f.__dim,
  verdictSeverity: f.verdict && f.verdict.adjustedSeverity,
})

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
const SEV = ['ship-blocker', 'critical', 'high', 'medium', 'low', 'info']

const RECON = {
  type: 'object',
  properties: {
    area: { type: 'string' },
    summary: { type: 'string' },
    hotspots: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          why: { type: 'string' },
          riskTags: { type: 'array', items: { type: 'string' } },
        },
        required: ['file', 'why'],
      },
    },
  },
  required: ['area', 'hotspots'],
}

const RESEARCH = {
  type: 'object',
  properties: {
    topic: { type: 'string' },
    checklist: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          check: { type: 'string' },
          why: { type: 'string' },
          whereToLook: { type: 'string' },
          severityIfFound: { type: 'string', enum: SEV },
        },
        required: ['check', 'whereToLook'],
      },
    },
    sources: { type: 'array', items: { type: 'string' } },
  },
  required: ['topic', 'checklist'],
}

const TOOLING = {
  type: 'object',
  properties: {
    npmAuditBackend: { type: 'string' },
    npmAuditFrontend: { type: 'string' },
    tscBackend: { type: 'string' },
    tscFrontend: { type: 'string' },
    eslintBackend: { type: 'string' },
    verifySecurity: { type: 'string' },
    notableIssues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tool: { type: 'string' },
          issue: { type: 'string' },
          severity: { type: 'string', enum: SEV },
          file: { type: 'string' },
        },
        required: ['tool', 'issue'],
      },
    },
  },
  required: ['notableIssues'],
}

const FINDINGS = {
  type: 'object',
  properties: {
    dimension: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          severity: { type: 'string', enum: SEV },
          category: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'string' },
          evidence: { type: 'string' },
          description: { type: 'string' },
          impact: { type: 'string' },
          fix: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
        required: ['title', 'severity', 'category', 'file', 'description', 'fix', 'confidence'],
      },
    },
  },
  required: ['findings'],
}

const VERDICT = {
  type: 'object',
  properties: {
    isReal: { type: 'boolean' },
    adjustedSeverity: { type: 'string', enum: SEV },
    reasoning: { type: 'string' },
    confirmedFileLine: { type: 'string' },
    falsePositiveReason: { type: 'string' },
  },
  required: ['isReal', 'reasoning'],
}

const SYNTH = {
  type: 'object',
  properties: {
    executiveSummary: { type: 'string' },
    themes: { type: 'array', items: { type: 'string' } },
    deduped: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          severity: { type: 'string', enum: SEV },
          category: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'string' },
          description: { type: 'string' },
          impact: { type: 'string' },
          fix: { type: 'string' },
          relatedFiles: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'severity', 'category', 'file', 'fix'],
      },
    },
    coverageGaps: { type: 'array', items: { type: 'string' } },
  },
  required: ['executiveSummary', 'deduped'],
}

// ---------------------------------------------------------------------------
// PHASE 1 — RECON + TOOLING (parallel) and PHASE 2 — RESEARCH (parallel)
// ---------------------------------------------------------------------------
phase('Recon')

const reconAreas = [
  { key: 'routes', desc: 'backend/src/routes/*.ts — all ~60 Express route files. Map which routes mount which middleware (authenticate, tenantResolver, facilityResolver, requireRole, checkFacilityFeature, validateInput). Flag routes that touch tenant data WITHOUT requireRole or without facility scoping, public routes, file-upload routes, webhook/externalApi/apiKeys/godDashboard/demo/scan routes.' },
  { key: 'middleware', desc: 'backend/src/middleware/*.ts — auth.ts, tenantResolver.ts, facilityResolver.ts, requireRole.ts, apiKeyAuth.ts, csrf.ts, sanitize.ts, validators.ts, planLimits.ts, audit.ts, cspNonce.ts. Map the real isolation + authz chain and how req.tenantPrisma / req.user / req.facilityId are set and trusted.' },
  { key: 'services-core', desc: 'backend/src/services/*.ts (non-AI) — authService, workOrderService, inventoryService, webhookService, storageService, emailService, planService, purchaseOrderService, etc. Map where prisma is used directly vs req.tenantPrisma, raw SQL ($queryRaw/$executeRaw), and trust boundaries.' },
  { key: 'ai-rag', desc: 'backend/src/services/ai/*.ts — ragPipeline, ragService, embeddingService, chatService, documentLoader/Processor, aiProviderService, costTracker. Map how companyId/facilityId scope vector search & embeddings, how user input reaches LLM prompts, and cross-tenant leakage risk.' },
  { key: 'frontend', desc: 'frontend/src — auth/token storage (zustand stores, localStorage), RouteGuard, dangerouslySetInnerHTML usage, API client, any client-side trust of role/feature flags, secrets in bundle.' },
  { key: 'config-schema', desc: 'backend/prisma/schema.prisma + backend/src/config/* (database, rbac, aiConfig, env). Map multi-tenant FKs/onDelete, JWT secret + crypto-js usage, CORS/helmet config, rate limiting, env handling.' },
]

const reconPromptFor = (a) => `You are a security recon mapper for the Neryth CMMS codebase (root: ${ROOT}).
Map ONLY this area: **${a.key}** — ${a.desc}

Read the actual files (Glob/Grep/Read). Produce an attack-surface map: the highest-risk files with WHY each is risky and risk tags (e.g. tenant-isolation, rbac, injection, file-upload, ssrf, secrets, prompt-injection, auth, csrf, data-integrity, race, error-handling). Be concrete with real file paths. Do NOT propose fixes here — just map hotspots a finder should dig into. Aim for the 8-15 riskiest files in this area.`

const toolingPrompt = `You are the tooling runner for an audit of the Neryth codebase (root: ${ROOT}). Run these and capture/summarize output (use the Bash tool; commands may be slow — that's fine; summarize, do not paste megabytes):
1. cd ${ROOT}/backend && npm audit --omit=dev --json   (summarize: total vulns by severity + the top 5 critical/high packages)
2. cd ${ROOT}/frontend && npm audit --json   (same summary)
3. cd ${ROOT}/backend && npx tsc --noEmit   (report error count + first ~15 errors; "clean" if none)
4. cd ${ROOT}/frontend && npx tsc --noEmit   (same)
5. cd ${ROOT}/backend && npm run lint   (report error/warn counts + notable security-relevant rules; "clean" if none)
6. cd ${ROOT}/backend && npm run verify:security   (this is scripts/security-verification.ts — report PASS/FAIL and any failing checks)
For each tool, fill the matching field with a short summary string. In notableIssues, list concrete actionable items (vulnerable package + advisory, real tsc error pointing at a logic bug, failing security check). If a command is unavailable or errors to set up, say so in that field and move on — do not block.`

const researchTopics = [
  { key: 'owasp-web-api', desc: 'OWASP Top 10 (2021) and OWASP API Security Top 10 (2023). Translate each category into concrete, greppable checks for an Express 4 + Prisma 5 + JWT REST API.' },
  { key: 'owasp-llm-rag', desc: 'OWASP Top 10 for LLM Applications (2025) + RAG-specific risks. Concrete checks for a LangChain pipeline using OpenAI/Anthropic/Ollama with pgvector, multi-tenant embeddings, document upload, and chatbots.' },
  { key: 'multitenant-saas', desc: 'Multi-tenant SaaS data-isolation pitfalls (tenant/facility scoping, IDOR, missing WHERE companyId, ORM tenant-extension bypass, cache key tenant-mixing, broadcast/websocket leakage). Search GitHub for real CVEs/postmortems and tenant-isolation checklists.' },
  { key: 'express-prisma-jwt', desc: 'Known footguns & CVEs for Express 4, Prisma 5 ($queryRawUnsafe / raw SQL), jsonwebtoken (alg confusion, missing verify options, refresh-token rotation), bcryptjs, multer (path traversal / unrestricted upload), helmet/cors misconfig, express-rate-limit bypass, crypto-js weak usage.' },
  { key: 'oss-tooling-rules', desc: 'GitHub OSS audit tooling & rule corpora applicable here: semgrep rules (returntocorp/semgrep-rules: javascript/typescript/express/jwt/nodejsscan), CodeQL JS security queries, njsscan, eslint-plugin-security rules, gitleaks/trufflehog secret patterns, and Claude Code "security-review"/"code-review" subagent & skill prompt patterns (awesome-claude-code collections). Extract the concrete rule CATEGORIES + what each looks for, so our finders can replicate them by hand.' },
]

const researchPromptFor = (t) => `You are a security research analyst calibrating an audit of a multi-tenant CMMS (Node 20 / Express 4 / Prisma 5 / PostgreSQL+pgvector / Redis / JWT+refresh / bcrypt / TOTP 2FA / React 18 / LangChain RAG with OpenAI default).
Research topic: **${t.key}** — ${t.desc}

Use WebSearch / WebFetch to pull current, authoritative sources AND real GitHub repositories (rule corpora, checklists, postmortems). Then DISTILL into a concrete, actionable checklist this codebase's finders can execute by reading code: each item = a specific check, why it matters, exactly where to look in a stack like ours, and the severity if violated. Prefer specific, greppable, high-signal checks over generic advice. 12-20 items. Cite sources (URLs/repos).`

const [reconResults, toolingPack, researchResults] = await Promise.all([
  parallel(reconAreas.map((a) => () =>
    agent(reconPromptFor(a), { label: `recon:${a.key}`, phase: 'Recon', schema: RECON, agentType: 'Explore' }))),
  parallel([() =>
    agent(toolingPrompt, { label: 'tooling', phase: 'Recon', schema: TOOLING, agentType: 'general-purpose' })]),
  parallel(researchTopics.map((t) => () =>
    agent(researchPromptFor(t), { label: `research:${t.key}`, phase: 'Research', schema: RESEARCH, agentType: 'general-purpose' }))),
])

const tooling = (toolingPack && toolingPack[0]) || null
const recon = reconResults.filter(Boolean)
const research = researchResults.filter(Boolean)

const reconContext = recon.map((r) =>
  `### area: ${r.area}\n${r.summary || ''}\n` +
  (r.hotspots || []).map((h) => `- ${h.file} — ${h.why} [${(h.riskTags || []).join(', ')}]`).join('\n')
).join('\n\n')

const checklistContext = research.map((r) =>
  `### ${r.topic}\n` +
  (r.checklist || []).map((c) => `- [${c.severityIfFound || '?'}] ${c.check} — look: ${c.whereToLook}`).join('\n')
).join('\n\n')

const toolingContext = tooling
  ? `Tooling signals — backend npm audit: ${tooling.npmAuditBackend || 'n/a'}; frontend npm audit: ${tooling.npmAuditFrontend || 'n/a'}; tsc(be): ${tooling.tscBackend || 'n/a'}; tsc(fe): ${tooling.tscFrontend || 'n/a'}; eslint: ${tooling.eslintBackend || 'n/a'}; verify:security: ${tooling.verifySecurity || 'n/a'}.\nNotable: ` +
    (tooling.notableIssues || []).map((n) => `${n.tool}: ${n.issue} (${n.severity || '?'})`).join(' | ')
  : 'Tooling signals unavailable.'

log(`Recon mapped ${recon.length} areas, research produced ${research.reduce((n, r) => n + (r.checklist || []).length, 0)} checklist items. Starting audit.`)

// ---------------------------------------------------------------------------
// PHASE 3 — AUDIT (finders) piped into PHASE 4 — VERIFY
// ---------------------------------------------------------------------------
phase('Audit')

const securityDims = [
  { key: 'tenant-isolation', title: 'Cross-tenant data isolation (THE #1 ship-blocker)', focus: 'Every DB query must be tenant-scoped via req.tenantPrisma. Hunt for direct `prisma.` usage in request handlers/services that touch tenant data, missing companyId filters, IDOR on :id params (findUnique by id without companyId guard), tenant-extension bypass, cache keys / Redis pub-sub that mix tenants, websocket/notification broadcast leakage, $queryRaw without tenant predicate.' },
  { key: 'facility-isolation', title: 'Facility-level isolation', focus: 'Non-admin users must only access assigned facilities. RAG and list queries must filter companyId AND facilityId. Find routes/services that resolve facility from client input without authorization, or omit facility scoping.' },
  { key: 'authn', title: 'Authentication (JWT, refresh, 2FA, password)', focus: 'jsonwebtoken verify options (algorithms pinned? secret strength? exp checked?), refresh-token rotation/revocation, TOTP 2FA bypass, bcrypt cost, password reset token entropy/expiry, session fixation, login rate limiting, account enumeration.' },
  { key: 'authz-rbac', title: 'Authorization / RBAC / privilege escalation', focus: 'The 10 RBAC blocking rules (REQUESTER cannot see costs/assignees, VIEWER no writes, TECHNICIAN cannot modify PM/approve WO, self-role-elevation blocked, facility creation ADMIN-only, etc.). Find mutating routes missing requireRole, role checks done client-side only, mass-assignment of role/companyId, horizontal/vertical escalation.' },
  { key: 'injection', title: 'Injection (SQL / NoSQL / command / path / SSRF)', focus: 'Prisma $queryRawUnsafe/$executeRawUnsafe with interpolation, string-built queries, child_process/exec, path traversal in file/storage/manuals/documents handlers, SSRF in webhook/integration/external fetch targets, template injection.' },
  { key: 'secrets-crypto', title: 'Secrets & cryptography', focus: 'Hardcoded secrets/keys/tokens, JWT secret defaults/fallbacks, crypto-js usage (ECB/weak/static IV/static key), insecure randomness for tokens, secrets logged, secrets shipped to frontend bundle, .env handling.' },
  { key: 'file-upload-storage', title: 'File upload / storage / S3', focus: 'multer limits & type validation (file-type vs trusting mimetype/extension), unrestricted upload, path traversal in keys, S3 presigned-URL scope/expiry, content-type sniffing, image processing (sharp) DoS, antivirus/size limits.' },
  { key: 'xss-csrf-headers', title: 'XSS / CSRF / security headers', focus: 'csrf middleware coverage on state-changing routes, DOMPurify/sanitize gaps, dangerouslySetInnerHTML, reflected/stored XSS via user content (comments, names, manuals), helmet CSP (cspNonce), CORS origin reflection/credentials, clickjacking.' },
  { key: 'ai-rag-security', title: 'AI / RAG security (OWASP LLM)', focus: 'Prompt injection via documents/work-order text/chat, RAG poisoning, cross-tenant embedding or context leakage (vector search not scoped by companyId/facilityId), unbounded LLM cost/abuse, PII to provider, system-prompt leakage, insecure output handling (LLM output rendered as HTML/executed).' },
  { key: 'api-webhooks-keys', title: 'External API / webhooks / API keys / rate limits', focus: 'externalApi.ts + webhooks.ts + apiKeys.ts + integrations: API key generation/storage/scoping/hashing, webhook signature verification & replay, godDashboard/admin tenant isolation, demo/scan endpoints exposure, rate-limit & plan-limit bypass, IDOR on public-ish endpoints.' },
]

const bugDims = [
  { key: 'bug-correctness-data', title: 'Logic / correctness / data-integrity bugs', focus: 'Wrong conditionals, off-by-one, incorrect status transitions (WO/PO lifecycle), money/units/RH math errors, missing transactions around multi-write ops, race conditions (TOCTOU on close/upsert/counters), pagination bugs, enum mismatches, cache invalidation correctness. Prioritize bugs with real user/data impact.' },
  { key: 'bug-async-errors', title: 'Async / error-handling / resource bugs', focus: 'Missing await (floating promises), unhandled rejections, swallowed errors that hide failures, error responses leaking internals or wrong status codes vs the {error:{code,message}} contract, N+1 queries, missing null/undefined guards causing 500s, resource/connection leaks (redis/streams/file handles), setInterval/timer leaks.' },
]

let DIMENSIONS = []
if (MODE === 'security') DIMENSIONS = securityDims
else if (MODE === 'bugs') DIMENSIONS = bugDims
else DIMENSIONS = securityDims.concat(bugDims)

const finderPromptFor = (d) => `You are an elite ${d.key.startsWith('bug') ? 'bug-hunting' : 'application-security'} auditor on the Neryth multi-tenant CMMS (root: ${ROOT}).
Stack: Node 20 / Express 4 / Prisma 5 / PostgreSQL+pgvector / Redis / JWT+refresh / bcrypt / TOTP 2FA / React 18 / LangChain RAG (OpenAI default). Tenant isolation = every query through req.tenantPrisma; non-admins only see ASSIGNED facilities; error contract = {"error":{"code","message"}}.

YOUR DIMENSION: **${d.title}**
Focus: ${d.focus}

Attack-surface map from recon (use it to target the riskiest files first):
${reconContext.slice(0, 9000)}

Best-practice checklist distilled from OWASP + GitHub OSS rule corpora (apply the items relevant to YOUR dimension):
${checklistContext.slice(0, 9000)}

${toolingContext}

METHOD: Read the ACTUAL code (Grep to locate patterns, Read to confirm). Confirm each issue against the real file before reporting — no speculation. For every finding give: precise file path + line(s), a short real code evidence snippet, concrete impact (what an attacker/user gets), calibrated severity (ship-blocker = cross-tenant breach / auth bypass / RCE; critical/high/medium/low otherwise), and a SPECIFIC fix (the exact change, ideally with the corrected code). Set confidence honestly. ONLY report issues in YOUR dimension. If you find nothing real, return an empty findings array — never invent. Quality over quantity, but be exhaustive within your dimension.`

const verifyPromptFor = (f, i) => `You are a skeptical senior verifier. Your DEFAULT stance is that the following finding is a FALSE POSITIVE until the real code proves otherwise. Try hard to REFUTE it.

CLAIM (${f.severity}) — ${f.title}
File: ${f.file}${f.line ? ' : ' + f.line : ''}
Description: ${f.description}
Claimed impact: ${f.impact || 'n/a'}
Evidence offered: ${f.evidence || 'n/a'}
Proposed fix: ${f.fix}

Open the real file at ${ROOT} and read the actual code + surrounding middleware/guards. Check: does the vulnerable/buggy code path truly exist and is it reachable? Is it already mitigated by an upstream guard (authenticate, tenantResolver, requireRole, validators, sanitize, csrf, the tenant Prisma extension)? Is the file:line accurate? Is the severity justified or inflated?
Return isReal=true ONLY if you independently confirmed it in the code AND it is genuinely exploitable/impactful. Otherwise isReal=false with the precise reason. Adjust severity to what the code actually warrants. ${i > 0 ? 'Be even more adversarial than a first-pass reviewer.' : ''}`

async function verifyFinding(f, dimKey) {
  const sev = String(f.severity || '').toLowerCase()
  const strong = ['ship-blocker', 'critical', 'high'].includes(sev)
  const n = strong ? (cfg.verifyStrong || 2) : 1
  const votes = (await parallel(Array.from({ length: n }, (_, i) => () =>
    agent(verifyPromptFor(f, i), { label: `verify:${base(f.file)}`, phase: 'Verify', schema: VERDICT, agentType: 'general-purpose' })
  ))).filter(Boolean)
  const yes = votes.filter((v) => v.isReal).length
  const isReal = votes.length ? yes >= Math.ceil(votes.length / 2) : false
  // adopt the most severe verifier-adjusted severity, else original
  let adjusted = f.severity
  for (const v of votes) {
    if (v.adjustedSeverity && SEV.indexOf(v.adjustedSeverity) < SEV.indexOf(adjusted)) adjusted = v.adjustedSeverity
  }
  return { ...f, __dim: dimKey, verdict: { isReal, adjustedSeverity: adjusted, votes } }
}

const audited = await pipeline(
  DIMENSIONS,
  (d) => agent(finderPromptFor(d), { label: `find:${d.key}`, phase: 'Audit', schema: FINDINGS, agentType: d.key.startsWith('bug') ? 'general-purpose' : 'neryth-cybersec' }),
  (res, d) => parallel(((res && res.findings) || []).map((f) => () => verifyFinding(f, d.key)))
)

const allFindings = audited.flat().filter(Boolean)
const confirmed = allFindings.filter((f) => f.verdict && f.verdict.isReal)
log(`Audit complete: ${allFindings.length} raw findings, ${confirmed.length} survived adversarial verification.`)

// ---------------------------------------------------------------------------
// PHASE 5 — SYNTHESIZE
// ---------------------------------------------------------------------------
phase('Synthesize')

const confirmedSlim = confirmed.map(slim)
const synthesis = await agent(
  `You are the lead synthesizer. Below are verified security & bug findings for the Neryth CMMS, each already confirmed by an adversarial verifier. Deduplicate (same root cause across files = one entry with relatedFiles), correlate into themes, and rank by real-world risk using the verifier-adjusted severity. Write a crisp executive summary a founder can act on. Keep every concrete fix. Note any coverage gaps the audit may have missed.

VERIFIED FINDINGS (JSON):
${JSON.stringify(confirmedSlim).slice(0, 90000)}

TOOLING SIGNALS:
${toolingContext.slice(0, 4000)}`,
  { label: 'synthesize', phase: 'Synthesize', schema: SYNTH, agentType: 'general-purpose' }
)

return {
  mode: MODE,
  stats: {
    reconAreas: recon.length,
    checklistItems: research.reduce((n, r) => n + (r.checklist || []).length, 0),
    dimensions: DIMENSIONS.length,
    rawFindings: allFindings.length,
    confirmedFindings: confirmed.length,
  },
  tooling,
  research,
  synthesis,
  confirmed: confirmedSlim,
}
