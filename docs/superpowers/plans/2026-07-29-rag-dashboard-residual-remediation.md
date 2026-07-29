# RAG, Dashboard Page Identity, and Residual Risk Remediation Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task.

**Goal:** Make manual ingestion fail closed and observable, evaluate real RAG quality against five official equipment manuals averaging roughly 200 pages, remove authenticated dashboard/page naming drift and harmful duplicate actions, and close or explicitly bound the remaining release warnings without weakening any existing gate.

**Architecture:** Keep tenant and facility isolation unchanged. Persist a small document-indexing state machine on `Document`, extract page-aware text into metadata-bearing chunks, and use the existing company+facility pgvector boundary. Add a committed corpus manifest and evaluator, but never commit third-party PDFs or provider secrets. Centralize authenticated route/page labels in one typed registry consumed by breadcrumbs, mobile navigation, command palette, and the affected page headings. Dependency work must prefer removal of unused duplicate packages and compatible upgrades; it must not trade a reachable moderate advisory for an unreachable-but-audit-high major-version advisory or silently lower coverage/security gates.

**Tech Stack:** TypeScript, Express, Prisma/PostgreSQL/pgvector, BullMQ, React 18, React Router, TanStack Query, Vitest, Playwright, Poppler, OpenAI embeddings/chat.

**Base:** `f91bada4fc39c0300369f1ee9a5143891edbfa5f`

**Execution branch:** `codex/live-critical-fixes-2026-07-28`

**Protected boundaries:** Do not edit `god-dashboard/`, `backend/src/middleware/tenantResolver.ts`, Docker/Compose/Caddy files, test infrastructure, or the squashed baseline migration. Do not commit downloaded manuals. Production verification must use one disposable company/facility and end with a zero-row/zero-file/zero-queue cleanup receipt.

## Corpus acceptance contract

The evaluation corpus is five publicly reachable, official manufacturer manuals:

| ID | Manufacturer/manual | Pages | Size | Role |
|---|---|---:|---:|---|
| `alfa-mab-206s` | Alfa Laval MAB 206S-24 separator manual | 190 | 5.7 MiB | mechanical operation, safety, service |
| `danfoss-vlt-hvac` | Danfoss VLT HVAC Drive programming guide | 338 | 5.7 MiB | parameters, alarms, troubleshooting |
| `kongsberg-pi50` | Simrad/Kongsberg PI50 operator manual | 148 | 10.0 MiB | catch monitoring and sensor operation |
| `kongsberg-ea600` | Kongsberg EA 600 operator manual | 253 | 2.5 MiB | hydrographic echo sounder operation |
| `cummins-onan-mdkbh` | Cummins Onan MDKBH marine generator operator manual | 82 | 7.3 MiB | engine/generator maintenance |

Total pages: `1,011`; mean: `202.2`. Every file is below the current 10 MiB upload limit. The Cummins PDF is permission-restricted at the PDF flag level but has a readable text layer; it doubles as the encrypted-PDF handling case. The manifest must pin URL, retrieval date, SHA-256, byte count, page count, extracted word/page statistics, and evaluation rights notes. No PDF is redistributed.

Minimum golden set:

- 3 answerable questions per manual: one exact numeric/unit fact, one procedure/order fact, and one warning/troubleshooting fact.
- 3 cross-document disambiguation questions that name the equipment and must cite the correct manual.
- 3 unanswerable or wrong-facility questions that must abstain.
- At least one table-heavy question and one page-boundary question.

Release thresholds:

- Ingestion: 5/5 documents reach `READY`; zero placeholder/empty indexes.
- Retrieval: Recall@5 `>= 0.90`; MRR `>= 0.80`; source-document correctness `>= 0.95`.
- Answers: deterministic required-fact score `>= 0.85`; harmful contradiction count `0`; abstention `3/3`.
- Citations: document citation `>= 0.95`; page citation `>= 0.85`.
- Latency: report actual ingest p50/p95 and chat p50/p95; target chat p95 `< 3s`, but do not hide a miss. A threshold miss blocks the “performance ready” claim and triggers one measured optimization loop.

---

### Task 1: Establish red-capable residual-risk gates

**Files:**

- Create: `scripts/check-authenticated-page-identity.cjs`
- Create: `scripts/check-no-new-explicit-any.cjs`
- Create: `frontend/src/config/routeLabelRegistry.test.tsx`
- Create: `backend/src/services/ai/documentProcessor.test.ts`
- Modify: `package.json`

**Step 1: Write failing checks**

- Page identity check must fail on:
  - `/assets` using `fleet` on mobile/palette while desktop/page uses `systems`.
  - `/work-orders` and `/maintenance` using fixed page titles instead of sector terminology.
  - authenticated static routes absent from breadcrumb identity coverage.
  - the two visible Dashboard controls with action id `create-workorder`.
- RAG processor tests must fail when PDF parsing returns an error/placeholder, when zero text is extracted, and when page metadata is absent.
- Explicit-`any` check compares the committed base to HEAD/working tree and fails only on newly added `any`, excluding generated files and explicit test-fixture allowlists.

**Step 2: Run the checks and preserve RED evidence**

Run:

```bash
node scripts/check-authenticated-page-identity.cjs
npm test --prefix frontend -- --run src/config/routeLabelRegistry.test.tsx
npm test --prefix backend -- --run src/services/ai/documentProcessor.test.ts
node scripts/check-no-new-explicit-any.cjs --base f91bada4fc39c0300369f1ee9a5143891edbfa5f
```

Expected: the first three fail for the known defects; no-new-`any` passes and closes the prior false-positive warning.

**Step 3: Review the harness**

Verify the checks inspect production-owned registries/components, cannot be satisfied by allowlisting the current defects, and do not parse `god-dashboard/`.

---

### Task 2: Remove the reachable root dependency vulnerability and bound React Router debt

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `frontend/src/lib/safeNavigation.ts`
- Create: `frontend/src/lib/safeNavigation.test.ts`
- Modify only if the scan proves dynamic use: `frontend/src/components/NotificationBell.tsx`
- Modify: `scripts/check-authenticated-page-identity.cjs`

**Step 1: Remove unused root Bull Board duplicates**

The runtime import exists only under `backend/`, which already owns patched Bull Board dependencies. Remove root `@bull-board/api` and `@bull-board/express` and refresh only the root lockfile.

Run:

```bash
npm audit --omit=dev --json
npm run lint
npm run build
```

Expected: root production high vulnerabilities go from 6 to 0; backend Bull Board build/tests remain green.

**Step 2: Add a navigation boundary regression test**

Test that external schemes, protocol-relative paths, encoded/backslash variants, and constructor-like payloads cannot become application navigation targets; valid same-origin relative paths remain allowed.

**Step 3: Keep the compatible package decision honest**

Do not upgrade React Router 6.30.4 to 7.18.x merely to clear the two moderate advisories: the current registry advisory set marks 7.12–7.18 as high for unstable RSC, while the app is React 18/BrowserRouter and does not use SSR, hydration data, or RSC. React Router 8.3 requires React `>=19.2.7` and Node `>=22.22`, beyond the repository’s Node 22.13 contract. Close reachable exposure through the safe-navigation gate and record the package advisory as platform-upgrade debt. A full React/Node/Router uplift is a separate release, not a silent patch in this one.

---

### Task 3: Persist a fail-closed document indexing state machine

**Files:**

- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260729120000_document_rag_index_status/migration.sql`
- Modify: `backend/src/routes/manuals.ts`
- Modify: `backend/src/routes/ai.ts`
- Modify: `backend/src/workers/documentWorker.ts`
- Modify: `backend/src/queues/index.ts`
- Create: `backend/src/routes/manualRagStatus.test.ts`
- Modify: `backend/src/workers/documentWorker.test.ts`
- Modify: `frontend/src/services/api/documents.ts`
- Modify: `frontend/src/services/api/documents.test.ts`
- Modify: `frontend/src/pages/Manuals.tsx`
- Create: `frontend/src/pages/Manuals.ragStatus.test.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Step 1: Add RED route/worker tests**

Tests must prove:

- queue unavailable never returns a false “index ready” state;
- unsupported formats do not enter the worker;
- worker start sets `PROCESSING`;
- empty/failed first extraction ends `FAILED` with a stable public error code
  and no embeddings; a failed refresh preserves the prior good embeddings,
  `indexedAt`, and usable `READY` state while recording a public
  `lastAttemptErrorCode`;
- successful atomic replacement ends `READY` with chunk/page counts and `indexedAt`;
- a retry moves `FAILED -> QUEUED -> PROCESSING -> READY`;
- status reads remain tenant/facility scoped and hide internal provider/stack details.
- deleting a ready manual removes its embeddings and document atomically before
  best-effort file cleanup; a database failure must never leave a live row whose
  file was already deleted.

**Step 2: Add the forward-only schema**

Add `DocumentRagStatus`:

```text
NOT_INDEXED | QUEUED | PROCESSING | READY | FAILED
```

Add fields for status, stable error code, chunk count, page count, queued/started/indexed timestamps, and last attempt. Backfill `READY` for documents with embeddings; otherwise retain `NOT_INDEXED`.

**Step 3: Make upload and retry truthful**

- Storage upload may still succeed independently.
- Facility-linked, extractable formats return `QUEUED` only when a real job exists.
- Queue absence records `FAILED/QUEUE_UNAVAILABLE` and surfaces a localized retry action.
- Unsupported storage formats record `NOT_INDEXED/UNSUPPORTED_FORMAT`; they never look RAG-ready.
- `GET /api/manuals/:id/rag-status` returns the durable state and counts.
- The manual list exposes the same public status projection, polls only while an
  item is `QUEUED`/`PROCESSING`, and offers a localized retry control for
  retryable failures. The UI must not issue one status request per card.
- Manual deletion first locks and atomically removes company-scoped embeddings
  plus the document row, then removes the owned file. This closes the existing
  `DocumentEmbedding` restrict-FK failure and file-before-database split-brain.

**Step 4: Verify migration and isolation**

Run Prisma validation/generation, focused tests, a fresh PostgreSQL migration deploy, same-tenant/facility reads, cross-facility 403/404 behavior, and cleanup.

---

### Task 4: Make PDF extraction page-aware and citations traceable

**Files:**

- Modify: `backend/src/services/ai/documentProcessor.ts`
- Modify: `backend/src/workers/documentWorker.ts`
- Modify: `backend/src/services/ai/ragPipeline.ts`
- Modify: `backend/src/services/ai/chatService.ts`
- Modify: `backend/src/services/ai/documentProcessor.test.ts`
- Modify: `backend/src/workers/documentWorker.test.ts`
- Modify: `backend/src/services/ai/ragPipeline.test.ts`
- Modify: `backend/src/services/ai/chatService.test.ts`
- Modify: `frontend/src/hooks/useAIChat.ts`
- Modify: `frontend/src/components/chat/ChatPanel.tsx`
- Modify: relevant frontend chat tests
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Step 1: Replace placeholder extraction with typed failure**

`extractDocument` must throw a stable typed extraction error. It must never
return or embed `[PDF content extraction unavailable]`. Preserve physical PDF
page order (including blank pages), fail closed when pagerender calls are
missing, and reject a document whose complete extraction is empty.

**Step 2: Produce page-aware chunks**

- PDF extraction returns ordered `{ pageNumber, content }` records plus page count.
- Chunk inside page boundaries; when overlap crosses pages, preserve `pageStart/pageEnd`.
- TXT/Markdown use page `null` and retain a source-level citation.
- Keep DOC/DOCX/XLS/XLSX/PPT/PPTX/image uploads storage-only and truthfully
  `NOT_INDEXED/UNSUPPORTED_FORMAT`. DOCX pagination is layout-dependent and is
  not part of this PDF evaluation slice.

**Step 3: Align producer and consumer metadata**

Every embedding metadata object must include:

```text
sourceDocument, fileName, fileType, pageNumber/pageStart/pageEnd,
chunkIndex, totalChunks, processedAt
```

`ragPipeline` must consume the same keys and never emit an empty source name when a canonical document exists.
`assembleContext` must return only the citations whose chunks actually fit in
the assembled context; truncated-away retrieval results must not appear as
answer evidence.
Sanitize and include the source name in the model-facing marker. Preserve the
same typed document/page-range citation through non-stream and SSE chat responses
and render it with localized page/page-range labels.

**Step 4: Verify atomicity and hostile inputs**

Provider failure, malformed PDF, encrypted-but-readable PDF, empty scan, and facility move races must preserve the previous good index or leave zero index on first attempt. No partial replacement is allowed.
Use the existing batch embedding primitive instead of one provider request plus
an artificial 100 ms delay per chunk. All provider batches must still finish
outside the atomic replacement transaction.

---

### Task 5: Build the reproducible real-manual RAG evaluator

**Files:**

- Create: `backend/src/services/ai/evaluation/manualCorpusManifest.ts`
- Create: `backend/src/services/ai/evaluation/manualCorpusManifest.test.ts`
- Create: `backend/src/services/ai/evaluation/ragEvaluator.ts`
- Create: `backend/src/services/ai/evaluation/ragEvaluator.test.ts`
- Create: `backend/scripts/run-manual-rag-eval.ts`
- Create: `docs/reports/2026-07-29-rag-manual-evaluation.md`
- Modify: `backend/package.json`
- Modify: `stress-test/scripts/05-rag-chat.js`
- Create: `stress-test/scripts/05-rag-chat.test.cjs`

**Step 1: Commit metadata, not PDFs**

The manifest contains official URLs, checksums, page/size/text statistics, rights notes, and golden questions. The downloader writes only to `tmp/pdfs`, verifies SHA/page/size/text coverage, and rejects redirects to terms/login pages.

**Step 2: Add deterministic scoring**

For each question record:

- expected source id and page range;
- required facts/units and forbidden contradictions;
- whether abstention is required;
- retrieval rank and citation result;
- provider answer, confidence, and latency.

Calculate Recall@5, MRR, source/page citation precision, required-fact score, abstention rate, p50/p95/max ingest time, retrieval time, provider time, and end-to-end time. Never let an LLM judge be the sole pass/fail authority.

**Step 3: Repair the stale k6 request**

Require a real `facilityId`, deterministic answerable prompts, explicit insufficient-evidence cases, and the `<3s` target. A 400 response must count as a failure, not a successful fast sample.

**Step 4: Run isolated baseline and post-fix evaluation**

Use a disposable PostgreSQL/pgvector + Redis runtime, an isolated test company/facility, and the real configured provider. Preserve sanitized JSON/Markdown evidence. Delete embeddings, documents, files, conversations, AI cost rows, queue jobs, facility, users, and company in dependency order.

---

### Task 6: Centralize authenticated route and page identity

**Files:**

- Create: `frontend/src/config/routeLabelRegistry.ts`
- Modify: `frontend/src/config/routeLabelRegistry.test.tsx`
- Modify: `frontend/src/config/sidebarRegistry.ts`
- Modify: `frontend/src/components/BottomNav.tsx`
- Modify: `frontend/src/lib/paletteCommands.tsx`
- Modify: `frontend/src/components/Breadcrumbs.tsx`
- Modify: `frontend/src/pages/FleetDashboard.tsx`
- Modify: `frontend/src/pages/WorkOrders.tsx`
- Modify: `frontend/src/pages/Maintenance.tsx`
- Modify: `frontend/src/pages/Manuals.tsx`
- Modify: `frontend/src/pages/Dashboard.tsx`
- Modify: `frontend/src/components/QuickActionsBar.tsx`
- Modify: `frontend/src/pages/Surveys.tsx`
- Modify: `frontend/src/pages/SurveyDetail.tsx`
- Modify: `frontend/src/pages/SurveyCreate.tsx`

**Step 1: Define one typed label source**

Each authenticated route gets:

- canonical route/pattern and module id;
- navigation/page heading/breadcrumb label source;
- parent breadcrumb identity;
- semantic action ids for create actions.

Every `NAVIGATION_ITEMS` id must have exactly one registry entry. Every static authenticated route in `App.tsx` must be covered or explicitly marked as redirect/dynamic detail.

**Step 2: Fix sector terminology drift**

- `/assets`: use `systems`, never `fleet`, in sidebar, mobile, palette, breadcrumb, and page heading.
- `/work-orders` and `/maintenance`: use sector terminology for nav, page title, dashboard create action, and command palette.
- `/manuals`: use one canonical Turkish term (`Kılavuzlar`) across terminology/nav/page.
- Dashboard sector name must resolve from locale; never show raw enum values.

**Step 3: Remove harmful duplicates**

- Keep one primary Dashboard create-work-order control; do not render two visible controls with the same semantic action id.
- Make the dedicated `/surveys/new` and `/surveys/:id/edit` pages canonical;
  route list/detail actions there and remove the parallel create/edit modal forms.
- Render manual filter and upload category choices from one typed category
  registry. `TECHNICAL_MANUAL` intentionally appears once in each separate
  control; it is not a duplicate option within one select.
- Add `data-action-id` only where it helps automated uniqueness checks; it must not leak authorization.

Do not change `capabilityRegistry` authorization behavior: the two similarly
shaped returns belong to distinct navigation/action decisions and are both
reachable. Existing lint and registry tests remain the protection.

**Step 4: Fix breadcrumb identity**

Cover `/access-management`, `/support`, `/material-requests`, `/slas`, `/scan/*`, `/my-facilities`, `new`, `edit`, and detail patterns. Do not show UUIDs or raw English URL segments as the localized page identity.

---

### Task 7: Remove authenticated UI literal drift found by the inventory

**Files:**

- Modify: `frontend/src/pages/SurveyDetail.tsx`
- Modify: `frontend/src/components/surveys/FindingsList.tsx`
- Modify: `frontend/src/components/dashboard/widgets/ComplianceStatus.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`
- Modify: `scripts/check-authenticated-page-identity.cjs`

**Step 1: Move authenticated literals to i18n**

Replace visible titles, field labels, placeholders, action `title`/`aria-label`, confirm copy, statuses, and severities with real keys. Preserve technical acronyms and placeholders.
Centralize survey type/status/severity/finding label resolvers, and replace
hardcoded date/currency formatting with the existing locale-aware helpers.

**Step 2: Add all 11 translations**

English is the semantic source; Turkish quality is manually reviewed. Other locales receive actual translations, not key echoes.
Correct the existing `surveys.title = "Title"` semantic defect in the affected
locales, converge Turkish manuals on `Kılavuzlar`, and fix German
`Handbucher -> Handbücher`.

**Step 3: Run semantic and parity gates**

The literal scanner, key-existence tests, strict parity, and sector leak check must all pass.

---

### Task 8: Coverage, tooling debt, and final release proof

**Files:**

- Modify only with focused justification: `backend/package.json`, `backend/package-lock.json`
- Modify only with focused justification: `frontend/package.json`, `frontend/package-lock.json`
- Modify: `.superpowers/sdd/progress.md`
- Create: `docs/reports/2026-07-29-rag-dashboard-residual-release.md`

**Step 1: Re-measure coverage honestly**

Run both full coverage suites. Require changed/new/critical-line ratchets to remain green. Report global backend/frontend coverage separately. Do not add exclusions or lower thresholds. If global 80% remains below target, create a ranked coverage backlog from the actual LCOV hotspots; do not call it closed.

**Step 2: Classify dev-only audit debt**

Test Vitest 4 and `tsx` upgrades only in an isolated dependency slice. Accept only if full tests, coverage, watch lifecycle, lint, and build remain green. Do not use `npm audit fix --force`, unsafe downgrades, or a toolchain change that masks tests. Dev-only advisory debt may remain explicitly bounded if the compatible upgrade fails.

**Step 3: Run full gates**

```bash
npx tsc --noEmit --prefix backend
npm run build --prefix backend
npm test --prefix backend
npm run lint --prefix backend
npm run build --prefix frontend
npm test --prefix frontend
npm run lint --prefix frontend
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run test:e2e
git diff --check
```

Run the Neryth V7.6 fixer-control quality gate and an independent final source/security review. No release with unresolved P0/P1 or tenant/facility/RBAC/RAG-grounding blocker.

**Step 4: Exact-SHA production release**

- Commit only scoped source/migration/manifest/test/report files.
- Push the branch.
- Run `scripts/deploy.sh --branch codex/live-critical-fixes-2026-07-28 --expected-sha <full-sha>` on `ssh neryth`.
- Verify backup, deployed marker, server HEAD, migrations, health, container status, and post-deploy logs.

**Step 5: Live acceptance**

Create a disposable test company/facility and authorized users. Upload the five verified PDFs through the real manual endpoint, poll durable RAG status to `READY`, run the golden and abstention question set, record answer quality/citations/timing, and browser-check the route/page naming matrix at desktop and mobile widths. Clean every owned fixture/file/queue key and prove company count `0`, document/embedding/conversation residues `0`, and post-cleanup error logs `0`.

## Definition of done

- No false-success manual indexing path remains.
- Real answers are measured against a reproducible 1,011-page official-manual corpus.
- Every authenticated route has a canonical identity; known sector drift/raw breadcrumb/duplicate-action defects are gone.
- Root production audit high count is zero.
- React Router and dev-tool advisory decisions are evidence-bounded, not hidden.
- No new explicit `any`; global and changed-line coverage are reported truthfully.
- Full gates, independent review, exact-SHA deploy, live RAG/browser acceptance, and zero-residue cleanup all pass.
