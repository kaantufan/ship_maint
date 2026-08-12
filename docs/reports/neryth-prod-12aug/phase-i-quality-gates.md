# Faz I — Repository kalite, security ve release evidence checkpoint

- Final implementation SHA: `1356eb9fef93a4547819d1cccffa6ddc1dc302ea`
- Full frontend coverage SHA: `c84c0123085705a8ef90cc7b15d7924be7dd1a26`
- Terminal boundary: `NOT_PROD_READY` / `APPROVAL_FORBIDDEN`
- Status: `CODE_GATES_PARTIAL_GREEN / RUNTIME_BLOCKED`

## Proven gates

| Gate | Result |
|---|---|
| Corrected exact-diff security scan | 160/160 paths, 6/6 complete candidate ledgers, 2 findings |
| Security remediation | Medium/P2 lockout and Low/P3 approval findings independently re-gated PASS |
| Frontend full Vitest | 142 files / 2,678 tests passed |
| Frontend immutable coverage | 1,771/1,875 changed lines = 94.45%; all per-file and anti-gaming gates passed |
| Backend/frontend typecheck | passed in a normal-path exact candidate checkout |
| Frontend production build | passed |
| Root/backend/frontend lint | passed |
| Raw SQL / upsert / API / scope | passed |
| i18n strict/leak | 11 locales × 2,875 keys; passed |
| Root/backend/frontend audit | zero vulnerabilities |
| Approval/deploy contracts | 14/14 passed at final implementation SHA |
| Operational security | 176/176 passed on the final implementation content |

## Environment-blocked gates

- Backend full run reached 4,542 passed, 121 skipped and 51 failures. Every
  failure was a listener `EPERM` or its timeout/server-not-running cascade. The
  failed run emitted no backend LCOV, so backend immutable coverage is not
  measurable in this sandbox.
- The sandbox rejects loopback and Unix-socket listen/connect operations and
  Docker API access. The guarded release runner cannot create its owned
  PostgreSQL, Redis, backend, sidecar or Chromium runtime.
- Therefore the 63-migration non-owner app-role run, 120 isolation titles, 38
  AI/RAG titles, 47 browser titles, cleanup-zero receipt and positive container
  PDF smoke are not proven at the final SHA.

No production, provider, DNS, store or real-user mutation was performed. These
blocks are release blocks, not permission to weaken or bypass the guarded
runner.
