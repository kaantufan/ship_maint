# Remaining Security Task Contracts

All implementers start from `023ac8f69f700a558bbd97d68e0f4f4d3ac5d568`, work only in their assigned worktree, run focused tests, self-review the complete diff, write the required report, and commit with a conventional English commit message. They must not deploy, push, change provider state, reveal secrets, or edit the user's dirty worktree.

## Backup migration implementer

- Worktree: `/private/tmp/neryth-remaining-backup`
- Branch: `codex/remaining-backup-cutover`
- Plan task: Task 2 in `docs/superpowers/plans/2026-07-16-remaining-security-blockers.md`
- Scope: `scripts/migrate-legacy-b2-backups.sh`, its new Node test, `scripts/lib/backup-manifest.sh` and `scripts/lib/b2-lifecycle.sh` only if necessary, root `package.json`, and `docs/superpowers/sdd/task-remaining-backup-report.md`.
- Forbidden: real B2 mutation, deletion, key rotation/revocation, Object Lock/lifecycle changes, production commands, plaintext persistence.
- Acceptance: focused Node tests and Bash syntax checks pass; migration is idempotent and fail-closed; no plaintext deletion path exists.

## AI limiter implementer

- Worktree: `/private/tmp/neryth-remaining-limiter`
- Branch: `codex/remaining-ai-limiter`
- Plan task: Task 3.
- Scope: `backend/src/config/aiConfig.ts`, `backend/src/services/ai/aiProviderService.ts`, `backend/src/services/ai/aiProviderService.test.ts`, `backend/src/services/ai/ollamaService.ts` only if the same queue defect is confirmed, and `docs/superpowers/sdd/task-remaining-ai-limiter-report.md`.
- Forbidden: unrelated AI behavior, endpoint limits, tenant/facility access, provider configuration defaults outside new bounded queue controls, production commands.
- Acceptance: bounded FIFO admission, explicit minute-rollover wake-up, timeout/overflow behavior, no leaked promises, focused tests/typecheck/lint green.

## AI privacy implementer

- Worktree: `/private/tmp/neryth-remaining-privacy`
- Branch: `codex/remaining-ai-privacy`
- Plan task: Task 4.
- Scope: provider-boundary helper/tests and existing AI chat/RAG/embedding files/tests named in Task 4; `backend/src/config/logger.ts` only if required; `docs/superpowers/sdd/task-remaining-ai-privacy-report.md`.
- Forbidden: DB schema/migrations, prompt/product redesign, tenant/facility filter weakening, raw prompt/query/content logging, production commands.
- Acceptance: high-confidence PII/secrets absent from external provider inputs and logs; normal maintenance language preserved; scope tests/typecheck/lint green.

## Report contract

Each report must contain:

1. Base SHA and final commit SHA.
2. Files changed and design decisions.
3. Failure modes handled.
4. Exact commands and exit results.
5. Self-review findings and fixes.
6. Remaining risks or a clear `None`.
7. Confirmation that no forbidden external/destructive action occurred.
