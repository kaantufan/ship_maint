# SRS, SDD, and README Documentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish current, evidence-bounded Neryth software requirements and design descriptions, then make them discoverable from the root and program-management README files.

**Architecture:** Treat source code, schema, release receipts, and `AGENTS.md` invariants as the current authority. Keep requirements separate from design decisions, label pilot and excluded scopes explicitly, and update the existing non-destructive plan/report catalogs without moving historical source files.

**Tech Stack:** Markdown, Node.js 22.13+, Git, repository link and catalog verification scripts.

## Global Constraints

- Preserve the dirty `/Users/kaantufan/Desktop/neryth` worktree and all unrelated user-owned files.
- Work only in `/Users/kaantufan/Desktop/neryth-program-closure-20260819` on `codex/program-closure-20260819`.
- Do not deploy, push, activate a paid provider, or mutate production.
- Keep SendGrid disabled and describe OpenAI as enabled within the existing pilot cost boundary.
- Do not claim GA, mobile release readiness, legal approval, hardware telemetry, or formal class approval.
- Requirements use stable IDs; design sections trace back to those IDs.
- Tenant isolation, facility isolation, deny-by-default RBAC, canonical API errors, malware quarantine, and RAG scope are ship-blocking invariants.

---

### Task 1: Establish the documentation baseline

**Files:**
- Inspect: `README.md`
- Inspect: `AGENTS.md`
- Inspect: `backend/prisma/schema.prisma`
- Inspect: `backend/src/routes/index.ts`
- Inspect: `backend/src/config/aiConfig.ts`
- Inspect: `docs/program-management/2026-08-19-current-state-summary.md`
- Inspect: `docs/program-management/release/2026-08-19-production-closure-packet.md`

**Interfaces:**
- Consumes: exact repository and production evidence at the start of this documentation change.
- Produces: a bounded fact set used by the SRS, SDD, and README.

- [x] **Step 1: Verify the clean documentation branch**

```bash
/Library/Developer/CommandLineTools/usr/bin/git status --short
/Library/Developer/CommandLineTools/usr/bin/git rev-parse HEAD
/Library/Developer/CommandLineTools/usr/bin/git rev-list --left-right --count \
  1a0ff96574da53c4a78f268377e821fc3bcb2fdc...HEAD
```

Expected: clean status, documentation branch HEAD, and a descendant relationship to the live production SHA.

- [x] **Step 2: Inventory current product surfaces**

```bash
rg -n '^model ' backend/prisma/schema.prisma
find backend/src/routes -maxdepth 1 -type f -name '*.ts' -print | sort
find frontend/src/pages -type f -name '*.tsx' -print | sort
```

Expected: current models, API route modules, and UI pages are visible without relying on historical roadmap prose.

### Task 2: Write the Software Requirements Specification

**Files:**
- Create: `docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md`

**Interfaces:**
- Consumes: Task 1 fact set and release boundaries.
- Produces: stable requirement IDs grouped by tenancy, authorization, CMMS workflows, documents, AI, integrations, operations, and non-functional controls.

- [x] **Step 1: Create the SRS structure**

The document must contain these exact top-level sections:

```markdown
# Neryth Software Requirements Specification (SRS)
## 1. Document Control
## 2. Purpose and Scope
## 3. Product Context
## 4. Users and Roles
## 5. Functional Requirements
## 6. Data Requirements
## 7. External Interface Requirements
## 8. Non-Functional Requirements
## 9. Pilot Acceptance and Release Boundaries
## 10. Requirements Traceability
## 11. Open Decisions and Deferred Scope
```

- [x] **Step 2: Bind requirements to testable IDs**

Use `FR-<AREA>-NNN`, `DR-<AREA>-NNN`, `IR-<AREA>-NNN`, and `NFR-<AREA>-NNN`. Every `MUST` requirement must include an acceptance statement or a traceability entry.

- [x] **Step 3: Scan for unsupported claims**

```bash
rg -n 'GA-ready|production-ready|class-approved|guaranteed prediction|paid email enabled' \
  docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md
```

Expected: zero unsupported claims.

### Task 3: Write the Software Design Description

**Files:**
- Create: `docs/specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md`

**Interfaces:**
- Consumes: SRS requirement IDs and current code structure.
- Produces: a current-state component, data, security, AI/RAG, storage, queue, deployment, and failure-mode design description.

- [x] **Step 1: Create the SDD structure**

The document must contain these exact top-level sections:

```markdown
# Neryth Software Design Description (SDD)
## 1. Document Control
## 2. Design Drivers and Constraints
## 3. System Context and Deployment View
## 4. Logical Architecture
## 5. Request and Authorization Design
## 6. Data Design
## 7. Core Workflow Design
## 8. Document, Malware, and RAG Design
## 9. AI Design
## 10. Queue, Outbox, and Worker Design
## 11. Frontend and PWA Design
## 12. External Integration Design
## 13. Security and Privacy Design
## 14. Reliability, Observability, and Recovery
## 15. Deployment and Release Design
## 16. Design Decisions and Trade-offs
## 17. SRS Traceability
## 18. Known Boundaries
```

- [x] **Step 2: Add architecture and critical flows**

Include one Mermaid deployment/context diagram and explicit sequences for protected requests, document quarantine-to-RAG, queue/outbox work, and exact-SHA deployment.

- [x] **Step 3: Verify referenced paths exist**

```bash
node -e "for (const p of ['backend/src/routes/index.ts','backend/src/config/tenantPrisma.ts','backend/prisma/schema.prisma','frontend/src/i18n/index.ts','scripts/deploy.sh']) require('fs').accessSync(p)"
```

Expected: exit 0.

### Task 4: Refresh README authority and navigation

**Files:**
- Modify: `README.md`
- Modify: `docs/program-management/README.md`

**Interfaces:**
- Consumes: completed SRS and SDD documents.
- Produces: accurate project status, current setup commands, pilot boundaries, and direct navigation to the canonical documentation set.

- [x] **Step 1: Replace stale status statements**

Update `v7.1`, unconditional `production-ready`, six-language, five-container, unsafe direct production Compose, and stale branch instructions with the bounded V7.6 pilot state and exact-SHA deploy authority.

- [x] **Step 2: Add canonical documentation links**

The root and program-management README files must link to:

```text
docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md
docs/specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md
docs/program-management/2026-08-19-current-state-summary.md
docs/program-management/2026-08-19-remaining-work-plan.md
```

- [x] **Step 3: Verify README anchors and relative links**

```bash
node -e "const fs=require('fs'); for (const f of ['README.md','docs/program-management/README.md']) { const s=fs.readFileSync(f,'utf8'); if (!s.includes('NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md') || !s.includes('NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md')) process.exit(1); }"
```

Expected: exit 0.

### Task 5: Reconcile the plan and report catalogs

**Files:**
- Modify: `docs/program-management/plans/README.md`
- Modify: `docs/program-management/plans/01-completed/INDEX.md`
- Modify: `docs/program-management/reports/README.md`
- Modify: `docs/program-management/reports/04-product-ux/INDEX.md`
- Modify: `docs/program-management/2026-08-19-current-state-summary.md`
- Modify: `docs/program-management/inventory/CLASSIFICATION_RULES.md`

**Interfaces:**
- Consumes: the completed documentation plan, SRS, and SDD.
- Produces: 73 classified plans and 142 classified reports with zero missing status.

- [x] **Step 1: Register the documentation plan as completed**

Add this plan to `01-completed` with its closed checkbox count and update plan totals from 72/8 to 73/9.

- [x] **Step 2: Register SRS and SDD as product/design reports**

Add both specifications to `04-product-ux` and update report totals from 140/12 to 142/14.

- [x] **Step 3: Update the current-state counts**

The summary must report exactly 73 plans and 142 reports with category totals matching their indexes.

### Task 6: Verify, commit, and refresh the Desktop mirror

**Files:**
- Verify: all modified Markdown files
- Refresh: `/Users/kaantufan/Desktop/Neryth-Plan-Rapor-Merkezi/`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces: a clean documentation commit and a hash-verified self-contained Desktop copy.

- [x] **Step 1: Run documentation gates**

```bash
/Library/Developer/CommandLineTools/usr/bin/git diff --check
node scripts/check-i18n-parity.js --strict
PATH=/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin \
  /opt/homebrew/bin/node scripts/check-neryth-prod-12aug-scope.cjs \
  --base f6acd34bef54bf7448eaa27a6e6046e7594b0897
```

Expected: whitespace clean, i18n parity clean, and scope contract clean.

- [x] **Step 2: Verify catalog counts and links**

```bash
rg -n 'Toplam kanonik plan:.*73|Toplam kanonik rapor:.*142' docs/program-management
```

Expected: both totals present; a link verifier reports zero broken links.

- [x] **Step 3: Commit only the documentation scope**

```bash
/Library/Developer/CommandLineTools/usr/bin/git add \
  README.md \
  docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md \
  docs/specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md \
  docs/program-management/2026-08-19-current-state-summary.md \
  docs/program-management/2026-08-19-remaining-work-plan.md \
  docs/program-management/README.md \
  docs/program-management/inventory/CLASSIFICATION_RULES.md \
  docs/program-management/plans/README.md \
  docs/program-management/plans/01-completed/INDEX.md \
  docs/program-management/reports/README.md \
  docs/program-management/reports/04-product-ux/INDEX.md \
  docs/superpowers/plans/2026-08-19-srs-sdd-documentation.md
/Library/Developer/CommandLineTools/usr/bin/git commit -m "docs(architecture): publish current SRS and SDD"
```

Expected: one conventional documentation commit; unrelated paths remain untouched.

- [x] **Step 4: Refresh and verify the Desktop mirror**

Copy the updated program center plus all 73 plan and 142 report sources, regenerate the SHA-256 manifest, and verify 215/215 source hashes and zero broken center links.
