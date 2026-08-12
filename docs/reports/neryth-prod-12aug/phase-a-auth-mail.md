# Phase A — Auth/mail staging acceptance

- Status: **PARTIAL_STATIC_ONLY**
- Source HEAD observed before this harness commit: `15169017efdfb6a05bbbca4db97db08b6c002d55`
- Acceptance binding: `scripts/run-auth-mail-acceptance.sh` requires (or derives) the exact current HEAD and rejects `NERYTH_AUTH_MAIL_EXPECTED_SHA` mismatches before any external action.
- External writes: **false**
- Cleanup: **NOT_RUN** — no disposable data was allocated.
- Captured: 2026-08-12 (local static harness run)

## Evidence boundary

This checkout has no approved disposable PostgreSQL owner credential, test inbox/mail-provider sandbox, provider webhook receipt, or usable Playwright dependency/browser. The guarded runner therefore did not contact PostgreSQL, a mail provider, a browser, DNS, deployment, or production data.

The following flows remain unclaimed: self-registration policy, admin invite, verification, login/workspace selection, forgot/reset, step-up password change, disable/delete revocation, provider delivery feedback, webhook signature readback, and zero-row cleanup. A static harness result is not runtime acceptance.

## Guarded runner result

`bash scripts/run-auth-mail-acceptance.sh --mode static` emits a secret-free JSON envelope with:

| Gate | Result |
| --- | --- |
| Disposable company/user/facility database state | `SKIPPED_UNAVAILABLE` |
| Approved test inbox/provider delivery and bounce feedback | `SKIPPED_UNAVAILABLE` |
| Real browser lifecycle | `SKIPPED_UNAVAILABLE` |
| Deployment/DNS/provider/store/live data | `NOT_RUN` |
| External writes | `false` |
| Cleanup | `NOT_RUN` |

The shell entrypoint is fail-closed: live mode returns `BLOCKED_EXTERNAL_PREREQUISITES` with `LIVE_ACCEPTANCE_DISABLED`; a mismatched expected SHA returns `FAILED_GUARD` before any network or mutation. No credentials, raw addresses, cookies, tokens, provider payloads, or auth headers are emitted.

## Verification performed

- `node --test scripts/run-auth-mail-acceptance.test.cjs`: **7 passed**.
- `bash -n scripts/run-auth-mail-acceptance.sh`: **passed**.
- `git diff --check`: **passed** for the Task7 patch.
- `npx playwright test tests/e2e/auth-mail-lifecycle.spec.ts --project=chromium`: **BLOCKED_STATIC_ONLY**; this checkout could not load `@playwright/test`, so no browser started and no test was claimed as passed.

The E2E spec contains explicit `PARTIAL_STATIC_ONLY` skips until an approved disposable environment and reviewed live runner are present. Enabling an environment flag alone throws a fail-closed `LIVE_ACCEPTANCE_NOT_INSTALLED` error.

## Required next run

Run only against a separately approved disposable tenant/company/user/facility set with owner readback, an approved test inbox or provider sandbox, signed delivery/bounce webhook evidence, and a real Playwright browser. Bind every result to an immutable expected SHA, record DB/outbox/token revocation state after each flow, and leave the report red if cleanup is incomplete.

No deploy, DNS/provider mutation, store submission, production-data readback, or external credential operation was performed.
