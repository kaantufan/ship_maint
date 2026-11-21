# Security remediation implementation plan

**Goal:** Resolve reviewed secret candidates and high-severity dependency findings without exposing values, rewriting original history, or relaxing release gates.

**Architecture:** Review findings against immutable historical blobs in memory, retaining metadata/proof only. Patch vulnerable dependency edges at compatible versions, then verify actual installed graphs and existing application behavior. Reconcile native provenance/SBOM only against independently reviewed inputs, never by accepting whatever a failed check produced.

**Tech stack:** Node22.13.0, npm lockfile v3, Vitest/Jest, Expo57, Gitleaks8.30.1, Trivy0.72.0.

## Global constraints

- Work only in this integration checkout; preserve original dirty worktrees and the complete private publication repository.
- No push, deploy, credential-use/rotation, history rewrite, broad allowlist or policy downgrade.
- Never print candidate values, matched source snippets or private URLs. Real/uncertain credentials require a separate authorized rotation/history decision.
- Prisma5.22 and baseline migrations remain unchanged. Existing tenant/facility/session/hash/privacy controls remain intact.
- Native results for source0c5d6256 remain historical evidence after dependency or executable changes; affected gates must be rerun.

## Task 1 — secret candidate review

Inputs: the76 full-history findings at immutable commits, stored as metadata outside the checkout. Reconstruct exact finding spans from Gitleaks redacted anchors only in memory. Prove noncredential cases using invalid JWT signatures, exact schema identifiers/idempotency inputs, documented CLI syntax, explicit truncated/sequential documentation examples, or real mock/assertion binding for synthetic test literals. Filename and entropy alone are insufficient.

- [ ] Produce a value-free ledger with an explicit proof or REVIEW_REQUIRED for every finding.
- [ ] If any actual/uncertain credential remains, stop its publication path; do not rewrite history or claim a clean scan.
- [ ] Add regression coverage for any new review helper before relying on it. No source-wide scanner exclusion is permitted.

## Task 2 — compatible high-severity backend fixes

Files: `backend/package.json`, `backend/package-lock.json`, a focused dependency contract test.

Registry-verified targets: multer2.3.0, nodemailer9.1.1, sharp0.35.4, @xmldom/xmldom0.8.15, js-yaml4.3.2. Change the direct minimum versions and narrow overrides accordingly. The actual LangChain audit `via` contains only js-yaml, so do not introduce a LangChain major upgrade.

- [ ] Add a failing locked/installed-version and compatibility test.
- [ ] Apply only the selected manifest edits and regenerate/install the lock under pinned Node with dependency scripts initially disabled.
- [ ] Require actual production `npm audit --audit-level=high --omit=dev`, backend typecheck/lint/build, relevant upload/email/image/AI tests and the full backend suite. Review lock diff for unrelated movement.

## Task 3 — mobile dependency/security graph

Files: mobile manifest/lock, native patch/provenance inputs and mobile-security validators/tests only as justified by inspected contracts.

- [ ] Resolve js-yaml3.x and4.x to registry-verified3.15.2 and4.3.2 without forcing a major API conversion on3.x consumers.
- [ ] Verify Expo's compatible direct expo-font peer and patch matrix. Review native screen-capture patch applicability before changing its package; never drop its security behavior to make installation succeed.
- [ ] Verify the vendored image-size source digest and actual dependency edges; reconcile exact provenance only after that review.
- [ ] Bind the local neryth-session-fence SBOM component to its exact package/link/source identity; test hostile substitutions instead of adding a generic name allowance.
- SBOM producer contract: run the generator only with npm `10.9.2`; it fails closed for other versions because npm `11.5.1` omits graph edges when identities have duplicate installation paths. On a CI/local environment whose bundled npm differs, explicitly invoke the caller through `npx --yes --package=npm@10.9.2 --call 'bash scripts/mobile-security/generate-sbom.sh mobile-sbom.cdx.json'`; ordinary generation never downloads or falls back to another producer.
- [ ] Require real zero-finding mobile audit, SBOM generation/validation/attestation, Expo doctor, mobile quality and clean native profile runs for the new source.

## Task 4 — remaining high findings and final verification

- [ ] Inspect the two auxiliary-tooling Trivy findings separately. Do not modify agent/provider configuration or god-dashboard; any compatible tooling lock correction must be isolated and reviewed.
- [ ] Re-run redacted complete-history/current-candidate scans, production dependency audits, Trivy, source/security/coverage checks and applicable native acceptance.
- [ ] Record PASS, FAIL and unexecuted external gates separately. Preserve previous evidence and leave publication/deployment untouched.

## Verification checkpoint — 2026-09-26

**Decision: NO-GO for publication/deployment.** This is an uncommitted working-tree checkpoint based on `0c5d6256685f8db09ee3d38dc0ae855ea5c19f1b`, not acceptance of that commit or of a new immutable candidate. No push, deploy, credential operation, or history rewrite was performed.

### Independently rerun checks

All commands below used Node `22.13.0`. The SBOM producer used npm `10.9.2`; merely prepending the Node binary directory still selects the ambient npm `11.5.1` on this machine.

| Command | Observed result |
| --- | --- |
| `npm --prefix backend test` | New dependency contract: 2/2; Vitest: 6,147 passed, 139 skipped; 342 files passed, 23 skipped. Skips are not passes. |
| `npm --prefix backend run build` / `run lint` | Both exit 0. |
| `npm --prefix mobile test` | Unit 6/6, kernel 1,382/1,382, component 452/452. |
| `npm --prefix mobile run test:contract` | 186/186, zero skipped. |
| `node --test scripts/mobile-e2e/*.test.mjs` | 393/393, zero skipped; harness tests, not device acceptance. |
| `npm --prefix mobile run typecheck` / `run lint` | Both exit 0. |
| `npm run check:raw-sql` / `npm run check:upsert` | Both pass with existing tenant-scope rules unchanged. |
| `npx --offline expo-doctor` (in `mobile/`) | 21/21 checks. |
| `npm audit --omit=dev --audit-level=high --json` (in `backend/`) | 0 high/critical; 3 moderate (`qs`, `body-parser`, `express`). |
| `npm audit --audit-level=high --json` (in `mobile/`) | 0 findings, including development dependencies. |
| `npx --offline --yes --package=npm@10.9.2 --call 'bash scripts/mobile-security/generate-sbom.sh NEW_OUTPUT.cdx.json'` | Fresh CycloneDX 1.5 output: 1,106 components, strict validator passes. |
| `node scripts/mobile-security/test-sbom.mjs NEW_OUTPUT.cdx.json` | Passes duplicate-ref union, missing-edge rejection, producer guard, local-source binding and hostile-input checks. |
| `node --test mobile/tests/contracts/image-size-remediation.contract.test.cjs` | 6/6, including installed ICNS/HEIF/JXL hostile-input termination and Metro resolution. |
| `git diff --check` | Exit 0. |

The SBOM artifact is new private evidence named `neryth-astra-sbom-20260926.cdx.json` outside the checkout. No previous report was replaced. Source review also corrected the local provenance helper's missing `lockPath` return value and changed the forged-SBOM test to an exclusive, run-owned temporary directory rather than a fixed external filename.

### Remaining blockers and limits

- The full-history Gitleaks review still has **76 findings**. The previous helper's 38 test-fixture and 9 identifier classifications are hypotheses, not clearance: its AST predicate searches unrelated calls in the source, and identifier shape does not establish usage. Even its 19 explicit `REVIEW_REQUIRED` records are therefore not a complete count of unresolved records. A safe AST review confirms specific mock/assertion contexts, but no blanket exclusion or full-history clearance is warranted. One seed-context probe stopped with `MULTILINE_REVIEW_REJECTED`; it supplied no proof for that candidate. No candidate values were retained in this document.
- Fresh Trivy `0.72.0` production-lock scan (`fs --scanners vuln --severity HIGH,CRITICAL --skip-db-update --skip-dirs '**/node_modules' --skip-dirs '**/.git' --exit-code 1 .`) still reports **4 HIGH, 0 CRITICAL** using the database updated on 2026-09-26. Two are `.kilo/package-lock.json` → `toml@4.1.1`: CVE-2026-63376 (fixed 4.1.2) and CVE-2026-77465 (fixed 4.2.0). That protected tooling lock was not edited; an explicit scope decision is needed.
- The other two Trivy findings are the existing vendored `image-size@2.0.3-neryth.0`: CVE-2025-71329 and CVE-2025-71330. Reviewed source guards and six installed-parser tests demonstrate mitigation of the documented infinite-loop paths. The prerelease version still triggers version-based findings. This is not a clean Trivy result; version relabeling, scanner suppression, and blanket policy exceptions were not used.
- `node scripts/mobile-security/test-artifact-attestation.mjs NEW_OUTPUT.cdx.json` failed because generated `mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy` is absent. No native file was fabricated or borrowed to turn the check green.
- Updated Expo/native dependencies still require fresh, clean-source iOS phone, Android phone, and Android tablet acceptance plus artifact attestation. Prior native PASS receipts belong to the older source only. No new native acceptance, production deployment, signing, store, or provider validation is claimed.

**Next:** complete candidate-specific secret proof, obtain a decision on the protected tooling lock, resolve the scanner's vendored-package finding without hiding it, and then bind remaining native/attestation evidence to an approved immutable candidate.

### Authorized tooling-lock follow-up

The user subsequently authorized updating **only** `.kilo/package-lock.json` for `toml`; no agent/provider configuration or other tooling dependency changes were authorized or made.

- Changed only `node_modules/toml` version, public registry URL and integrity: `4.1.1` → `4.2.0`. The existing `effect` declaration `^4.1.1` accepts this version; the Node `>=20` engine remains unchanged.
- The primary verification fetched the public tarball, checked its SHA-512 integrity against the lock, and byte-compared all seven extracted runtime-package files against that verified archive. Three isolated subprocess checks passed: normal parse API, prototype-traversal rejection without prototype pollution, and bounded handling of deeply nested arrays/inline tables (five-second timeouts).
- Reproduction helper outside the checkout: `toml-4.2.0-audit/verify.cjs`; executed with Node `22.13.0`. `git diff -- .kilo/package-lock.json` confirms only the three intended fields changed; `git diff --check` passes.
- A fresh primary full-tree Trivy scan with the same HIGH/CRITICAL command now reports **2 HIGH, 0 CRITICAL**, both the existing mobile `image-size` entries above. The two `toml` findings are gone. This supersedes the earlier four-finding checkpoint; it is still not a clean Trivy gate.
- A worker's broader-severity tooling scan also reported the unrelated MEDIUM `uuid@13.0.0` / CVE-2026-41907. It was not changed under the narrow authorization. Actual Kilo/plugin startup is untested; no plugin was installed or launched.

**Current next step:** complete exact-span secret adjudication and resolve the remaining vendored-package scanner findings, then produce fresh native and artifact-attestation evidence. No commit, push, or deployment occurred during this continuation.
