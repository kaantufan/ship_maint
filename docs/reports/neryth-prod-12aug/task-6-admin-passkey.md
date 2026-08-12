# Task 6 — Platform admin passkey session bootstrap

- Implementation and runtime evidence SHA: `7dcafbfb1e86d1315ed3b1ea7ff37fece130d970`
- Branch containing the evidence: `codex/Neryth_prod_12Aug`
- Status: **LOCAL_DISPOSABLE_RUNTIME_GREEN / EXTERNAL_PRODUCTION_PENDING**
- Production, provider, DNS, store, and real-user mutations: **none**

## Root causes closed

The original silent redirect was not one bug. The exact-SHA browser rehearsal
exposed the failures in sequence:

1. production mode rejected the loopback admin host before password bootstrap;
2. the enrollment guard rejected the recovery-scoped `/api/admin/me` identity
   bootstrap, so the security child route never mounted;
3. the first WebAuthn rehearsal used `127.0.0.1` as the RP ID, which Chromium
   rejected with `SecurityError: This is an invalid domain.`;
4. the test attempted a second login before creating the required one-time
   recovery-code set; the deny-by-default enrollment policy correctly returned
   `ADMIN_BOOTSTRAP_ENROLLMENT_REQUIRED`;
5. facility hydration raced the first selector click in the same focused
   release suite and was moved to a pre-paint layout effect.

The final flow preserves separate platform-admin state and cookies, permits
only the authenticated recovery identity read before enrollment, keeps every
other control-plane route closed, registers a real virtual passkey, generates
recovery codes, logs out, performs password plus WebAuthn assertion, persists
the server session, and proves `/api/admin/me` plus the protected admin route.

## Runtime evidence

Command, run from the clean detached rehearsal worktree with Node 22.13.1:

```bash
NERYTH_NODE22_BIN_DIR=/opt/homebrew/Cellar/node@22/22.13.1/bin \
PATH=/opt/homebrew/Cellar/node@22/22.13.1/bin:$PATH \
./scripts/rehearse-release.sh \
  --expected-sha 7dcafbfb1e86d1315ed3b1ea7ff37fece130d970 \
  --suite focused
```

Evidence summary:

| Gate | Result |
| --- | --- |
| Backend production TypeScript build | PASS |
| Frontend production Vite/PWA build | PASS |
| Disposable PostgreSQL migrations | PASS — 49/49 applied |
| Disposable Redis and production backend | PASS |
| Focused Playwright release manifest | PASS — 5/5 observed, 0 skipped |
| Chromium virtual authenticator | PASS — registration and assertion |
| Admin recovery setup | PASS — provider-free one-time state rendered |
| Atomic `/api/admin/me` bootstrap | PASS — `PASSWORD_WEBAUTHN` and session UUID |
| Cookie contract | PASS — admin refresh/session cookies are HttpOnly, Strict, `/api` |
| Tenant/facility focused browser flows in the same manifest | PASS |
| Cleanup | PASS — all fixture rows, containers, volumes, ports, PIDs, process groups, temporary files: 0 |
| Exact-SHA / clean-tree readback | PASS |

The final markers were:

```text
RELEASE_RESULTS_VERIFIED phase=focused expected=5 observed=5 skipped=0
RELEASE_REHEARSAL_PASS sha=7dcafbfb1e86d1315ed3b1ea7ff37fece130d970 suite=focused load_profile=none
GUARDED_CLEANUP original_exit=0 ... sha_unchanged=1 tree_clean=1
```

## Focused static/unit gates

- Admin bootstrap, authorization, and route tests: 23/23 PASS for the identity
  bootstrap change; the attested loopback middleware and resolver matrix:
  72/72 PASS.
- Passkey E2E source/manifest contract: 5/5 PASS.
- Release rehearsal contract: 30/30 PASS after the facility hydration fix.
- Backend typecheck/lint, frontend typecheck/targeted lint, scope gate, shell
  syntax, and `git diff --check`: PASS for their respective commits.

## Risks and evidence limits

- Chromium used a CDP virtual authenticator, not a physical security key or a
  production browser profile.
- No production admin account, production cookie, external IdP, DNS, provider,
  or live database was contacted.
- Required-mode rollout and multi-device recovery still need a human-owned
  staging ceremony with at least two physical passkeys and recovery-code
  custody evidence.
- The safe WebAuthn diagnostic records only exception `name` and `message`; it
  never records credential, challenge, assertion, token, cookie, or raw codes.

## Decision

Task 6's local implementation and disposable real-browser acceptance are
green. Production enablement remains outside this task and requires the final
Task 41 risk review plus a separate human approval after physical-passkey
staging evidence.
