# Plan and Report Documentation Organization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a non-destructive, evidence-backed plan/report control center in the repository and a matching Desktop navigation hub without moving or overwriting user-owned documents.

**Architecture:** Keep every existing document at its current path because the active `server_switch` worktree is dirty and contains many live nested worktrees. Add a canonical classification layer under `docs/program-management/` and a local mirror under `/Users/kaantufan/Desktop/Neryth-Plan-Rapor-Merkezi/`; each category index links to the original source, records its status, and separates repository snapshot evidence from live-production evidence.

**Tech Stack:** Markdown, Git file inventory, SHA-bound production state, Node.js 22 validation, POSIX path/link checks.

## Global Constraints

- Preserve all pre-existing modified and untracked files in `/Users/kaantufan/Desktop/neryth`.
- Do not move, rename, delete, stage, commit, prune, or clean any existing plan, report, worktree, branch, or production artifact.
- Treat `/Users/kaantufan/Desktop/neryth` at `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054` as a documentation snapshot, not the deployed release.
- Treat production SHA `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` as live only after fresh SSH readback.
- Classify archived documents as historical even when their old checkboxes remain open.
- Classify a plan as completed only when checkbox closure or external runtime/release evidence exists; otherwise use in-progress, not-started, or status-missing.
- Keep SendGrid payment/activation out of the remaining-work plan unless the user explicitly reverses the no-payment decision.
- Keep V8 implementation and external writes unauthorized until its G0 audit passes and the user explicitly starts V8 execution.

---

### Task 1: Inventory and Classify Canonical Sources

**Files:**
- Read: repository tracked/untracked documentation under `docs/`, `.superpowers/sdd/`, `reports/`, and root plan/report files
- Read: `/Users/kaantufan/Desktop/neryth-customer-pilot-release/docs/superpowers/plans/2026-08-17-production-openai-pilot.md`
- Create: `docs/program-management/inventory/CLASSIFICATION_RULES.md`
- Create: `docs/program-management/inventory/WORKTREE_REGISTRY.md`

**Interfaces:**
- Consumes: Git inventory, plan checkboxes/status lines, `.v8/state.json`, `.conductor/state.json`, and live production marker/health readback.
- Produces: Deduplicated source registry and explicit classification rules.

- [x] **Step 1: Capture the repository boundary**

Run:

```bash
/Library/Developer/CommandLineTools/usr/bin/git status --short --branch
/Library/Developer/CommandLineTools/usr/bin/git worktree list --porcelain
```

Expected: `server_switch` remains untouched; existing dirty/untracked entries are recorded but not modified.

- [x] **Step 2: Extract document evidence**

For every canonical Markdown/HTML plan or report, record its title, checked/open checkbox counts, explicit status line, and whether it lives under `docs/archive/`.

Expected: every source appears in exactly one plan-status index or one report-topic index; duplicate worktree copies are excluded and documented.

- [x] **Step 3: Write classification and worktree registries**

Create the two inventory files with the exact evidence hierarchy and current active/prunable worktree list.

Expected: no source file is moved and all status claims identify their evidence boundary.

### Task 2: Build the Repository Control Center

**Files:**
- Create: `docs/program-management/README.md`
- Create: `docs/program-management/2026-08-19-current-state-summary.md`
- Create: `docs/program-management/2026-08-19-remaining-work-plan.md`
- Create: `docs/program-management/plans/{01-completed,02-in-progress,03-not-started,04-status-missing,05-historical}/INDEX.md`
- Create: `docs/program-management/reports/{01-release-production,02-security,03-quality-testing,04-product-ux,05-market-commercial,06-operations-incidents,07-historical}/INDEX.md`

**Interfaces:**
- Consumes: Task 1 registry and evidence classification.
- Produces: One repository entry point, one full status report, one executable remaining-work plan, and category navigation.

- [x] **Step 1: Write the current-state report**

Separate completed, partial, not-started, missing, and historical work. Record deployed SHA, repository divergence, production health, V8 gate, AI/SendGrid/mobile boundaries, and documentation confidence.

Expected: no broad-GA or completion claim relies only on an old report or checkbox.

- [x] **Step 2: Write the remaining-work plan**

Order remaining work by P0/P1/P2/P3, with exact source files, commands, gates, rollback boundaries, and completion evidence.

Expected: every incomplete or missing program from the summary maps to a concrete task; no `TBD`, `TODO`, or “implement later” placeholder remains.

- [x] **Step 3: Write plan/report category indexes**

Generate one row per canonical source with path, title, evidence signal, and classification note.

Expected: all indexed links resolve locally.

### Task 3: Build the Desktop Navigation Hub

**Files:**
- Create: `/Users/kaantufan/Desktop/Neryth-Plan-Rapor-Merkezi/README.md`
- Mirror: repository summary, remaining-work plan, inventories, and category indexes under the same relative tree.

**Interfaces:**
- Consumes: Repository control-center files from Task 2.
- Produces: A Desktop-first navigation surface whose entries link to the original repository/worktree documents.

- [x] **Step 1: Create the Desktop tree**

Use the same plan/report category names as the repository tree.

Expected: no existing Desktop file or directory is overwritten; the target directory must not pre-exist.

- [x] **Step 2: Mirror the control documents**

Copy only newly generated control-center Markdown files; do not duplicate the underlying plan/report corpus.

Expected: repository and Desktop control documents have the same content; Desktop copies normalize source links to absolute paths so they remain clickable outside the repository.

### Task 4: Verify Documentation Integrity

**Files:**
- Verify: all files created by Tasks 1–3
- Preserve: every pre-existing Git status entry

**Interfaces:**
- Consumes: Final repository and Desktop trees.
- Produces: Link, coverage, hash, and dirty-state preservation evidence.

- [x] **Step 1: Validate Markdown links and category coverage**

Run a bounded Node.js 22 checker that resolves every local Markdown link and asserts each canonical source is present in exactly one category index.

Expected: zero broken local links, zero duplicate classifications, zero unclassified canonical sources.

- [x] **Step 2: Verify mirror parity**

Compare normalized Markdown content for each mirrored control document after resolving repository-relative links to their absolute source paths.

Expected: every pair is semantically identical and every normalized Desktop link resolves.

- [x] **Step 3: Verify dirty-state preservation**

Compare the final Git status with the captured baseline after excluding only `docs/program-management/` and this implementation-plan file.

Expected: all pre-existing modified/untracked entries remain byte-for-byte present; no file is staged.

## Self-Review

- Spec coverage: The plan creates both requested Markdown outputs, organizes plans by completed/in-progress/not-started/missing/historical, organizes reports by topic, and creates both repository and Desktop navigation trees.
- Placeholder scan: No unfinished implementation placeholder is present; terms such as “remaining” describe classified work, not missing instructions.
- Type consistency: Category names and file paths are identical across Tasks 1–4 and the repository/Desktop mirror.
