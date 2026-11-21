# iOS reconnect queue/evidence convergence

Date: 2026-09-25

## Result

**The requested reconnect stall is fixed and native-proven in this recorded run.** Offline submit, durable relaunch and reconnect all passed. The baseline database reached **three COMPLETED batches and seven APPLIED operations**, including evidence, measurement and work completion. Full iOS acceptance remains **FAILED / release NO-GO** because the subsequent account scenario could not find `sign-in-workspace`.

Final tested source: `75d285878f50a4c92e2735167a4f4d4cd2453625`, tree `449829b0f59853eaf89527af3c59a433d3571701`, branch `codex/mobile-sync-exact-json-20260923`. A later documentation-only commit is not the native-tested SHA. No production/mobile sync logic, data/schema, provider/signing configuration or physical device was changed. No push/deploy occurred.

## Root cause and evidence

Earlier iOS gateway logs ended in an unhandled TLSSocket `read ECONNRESET` and Node process termination:

- Source834af18, run9c732b750cf97524baffc4765aaaeb6e: `gateway.redacted.log:69–84`.
- Source4af5540, rune237388b1a2a0e10d28797f49c868daa: the same fatal error at lines73–87.

With the local HTTPS gateway dead, the application could no longer complete requests needed by evidence/queue recovery. The earlier baseline snapshot contained only one APPLIED WORK_ORDER_START. Runtime scheduling or an upload implementation defect was not established by that snapshot alone.

`proxyUpgrade` rejected disallowed requests before installing a client socket error listener. Node hands upgraded sockets to the caller without its normal HTTP error handling. A reset during rejected-connection shutdown could therefore terminate the entire gateway. A deterministic regression exercised a verified loopback TLS connection, reached the real rejection handler, then emitted ECONNRESET on the actual server TLSSocket; it failed before the fix. This is injected-event evidence, not a claim to reproduce OS timing or identify the original rejected URL, which sanitized logs do not disclose.

## Narrow changes

1. `scripts/mobile-e2e/https-gateway.mjs`: attach the client error listener at upgrade entry, before rejection, and destroy only the affected socket. Existing accepted-tunnel upstream cleanup, path allowlist, body/header limits and TLS verification remain intact. No process-wide uncaught-exception suppression was added.
2. `scripts/mobile-e2e/https-gateway.test.mjs`: rejected-upgrade/reset/healthy-HTTPS regression plus an accepted-tunnel control that verifies data forwarding and paired shutdown.
3. `mobile/e2e/maestro/01-offline-submit.yaml`: use the established clipboard/paste path for the iOS synthetic meter fixture, then clear the clipboard. Two initial validation attempts failed before reconnect at the existing exact101 assertion. Android input and the exact-value assertion remain unchanged. This prerequisite adjustment is not a production text-entry fix.
4. iOS failure-evidence and native-runner source tests lock the fixture-entry/readback ordering. No queue, lease, authority, payload/hash or receipt assertion was weakened.

## Source validation

Node22.13.0 commands:

| Command / location | Result |
|---|---|
| `node --test --test-reporter=spec --test-name-pattern="rejected WSS client reset" scripts/mobile-e2e/https-gateway.test.mjs` /root | Failed before fix, passed after fix |
| `node --test --test-reporter=spec scripts/mobile-e2e/https-gateway.test.mjs` /root | **25 passed** |
| `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs` /root | **362 passed** |
| `node --check scripts/mobile-e2e/https-gateway.mjs` /root | **exit0** |
| `node --test --test-reporter=dot tests/contracts/*.test.cjs` /mobile | **182 passed** |
| `git diff --check` /root | **exit0** |

The new iOS fixture-entry contract also failed before its change and passed afterwards. Independent static review found no confirmed gateway blocker and explicitly did not claim native convergence from unit tests. Production TypeScript sources were unchanged; prior full-suite results are not presented as new executions.

## Canonical attempts

Each used the existing owner-controlled runner:

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
  scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

Reports remain under `/private/tmp/neryth-mobile-e2e-reports/<source>/<run>/`, without retrospective edits.

| Source | Run | Result |
|---|---|---|
| `616d2f03b93be45d561189fa1ad70571d27a18be` | `332f63a2b2b20f2df4b2f2594d684820` | FAILED before reconnect at exact101 meter assertion; cannot prove reconnect recovery. |
| `616d2f03b93be45d561189fa1ad70571d27a18be` | `7caa0832073a70523753e3e4ab681c8e` | Same prerequisite failure on one explicit same-source retry. No repeated-until-green acceptance claim. |
| `75d285878f50a4c92e2735167a4f4d4cd2453625` | `5e47a8d24c557c21e4cea95c2b42e579` | Offline, relaunch and reconnect passed; account failed afterwards. Valid FAILED receipt; cleanup complete. |

All three failed receipts were independently validated against their exact source SHA.

## Final native/database evidence

Final directory:
`/private/tmp/neryth-mobile-e2e-reports/75d285878f50a4c92e2735167a4f4d4cd2453625/5e47a8d24c557c21e4cea95c2b42e579/`

- `maestro-offline.redacted.log:3`: PASS,1m45s.
- `maestro-relaunch.redacted.log:3`: PASS,11s.
- `maestro-reconnect.redacted.log:3`: PASS,25s, with the existing immutable applied-receipt assertion retained.
- `gateway.redacted.log`: requests continue beyond the previous failure point, with no unhandled ECONNRESET termination observed in this run.
- `sync-state.json`: three COMPLETED batches; seven APPLIED operations: three CHECKLIST_ITEM_CAS, one EVIDENCE_DESCRIPTOR_APPEND, one MEASUREMENT_APPEND, one WORK_ORDER_COMPLETION_SUBMIT, one WORK_ORDER_START. Zero accepted/processing/retryable/conflict/rejected/quarantined counts in the captured baseline scope.
- `maestro-account.redacted.log:3`: FAILED, `Element not found: Id matching regex: sign-in-workspace`. Cause not investigated in this reconnect-scoped change.
- `run-metadata.json`: FAILED overall, source/redaction verified, all13 cleanup status codes zero. Final whole-suite DB/hash/audit and push-race gates were not reached; the baseline diagnostic is not a substitute for those gates.

Independent validation (Node22.13.0):

```sh
node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt \
  --receipt /private/tmp/neryth-mobile-e2e-reports/75d285878f50a4c92e2735167a4f4d4cd2453625/5e47a8d24c557c21e4cea95c2b42e579/receipt.json \
  --artifact-dir /private/tmp/neryth-mobile-e2e-reports/75d285878f50a4c92e2735167a4f4d4cd2453625/5e47a8d24c557c21e4cea95c2b42e579 \
  --expected-commit 75d285878f50a4c92e2735167a4f4d4cd2453625
```

Result: **exit0**, validating a truthful FAILED receipt, not full acceptance. Git was clean after the run; Docker showed only the two pre-existing unrelated containers.

## Next boundary

Investigate the iOS account-flow sign-in-state/selector failure while preserving account-access and vault boundaries. Do not infer its cause from the absent selector. The prior meter-entry variability and physical typing behavior are not declared resolved. Physical-device, provider-delivery, store and production approval remain separate gates.
