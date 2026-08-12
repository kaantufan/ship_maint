# Security Audit: Mobile image metadata parser denial of service

Outcome: `FIXED_LOCAL_BUILD_CHAIN`

Date: 2026-08-12

Code SHA: `fb86ffa8b56f2fffcdc8631a9eed46cbf4238805`

Branch: `codex/Neryth_prod_12Aug-mobile-client`

## Finding and reachability

- **HIGH / CVSS 7.5** — `GHSA-w3rx-r6r6-pgpr`: a zero-length ICNS entry can keep the synchronous parser offset unchanged forever.
- **HIGH / CVSS 7.5** — `GHSA-5p2g-fcmc-qvqq`: zero-size JXL/HEIF boxes can keep metadata traversal from making progress.
- Exact dependency path before remediation: `expo@57.0.11 -> @expo/metro@56.0.0 -> metro@0.84.4 -> image-size@1.2.1`.
- Concrete sink: Metro `src/Assets.js` calls `image-size` synchronously while calculating asset dimensions. A crafted or replaced repository image can therefore block development, CI or native export. The parser is a build-time dependency and is not shipped as an application runtime image-upload parser.
- Security invariant: every ICNS entry or ISO-BMFF box traversal must advance by a validated positive bounded length or throw. No attacker-controlled buffer may retain the same loop offset.

## TDD evidence

Before the patch, `mobile/tests/contracts/image-size-remediation.contract.test.cjs` ran each hostile input in a subprocess with a one-second deadline:

- ICNS zero-length entry: `SIGTERM` timeout (`RED`).
- JXL zero-size partial stream: `SIGTERM` timeout (`RED`).
- HEIF zero-size nested box: terminated because the installed 1.2.1 artifact already carried a shared `findBox` progress fallback, but the installed package remained inside both advisories' affected range.
- Legitimate checked-in PNG: parsed successfully (`CONTROL PASS`).

After the patch, all three malicious cases terminate fail-closed, the direct PNG control remains valid, and a real Metro `getAssetSize('png', hostileBuffer, ...)` call terminates with `Invalid ICNS entry length`.

## Patch

The narrow complete fix is a repository-vendored runtime fork:

- `mobile/vendor/image-size` starts from the exact MIT-licensed `image-size@1.2.1` npm artifact.
- Fork identity is `image-size@2.0.3-neryth.0`, kept private and unpublished.
- `dist/types/icns.js` validates entry headers, positive minimum entry size, monotonic offsets and file bounds.
- `dist/types/utils.js` rejects undersized/zero ISO-BMFF boxes and validates strictly increasing offsets.
- `dist/types/jxl.js` validates full/partial codestream box sizes and monotonic progress.
- `mobile/package.json` declares `file:vendor/image-size` directly because `metro.config.cjs` imports it directly; the `$image-size` npm override binds Metro's transitive request to the same reviewed fork.
- Provenance binds upstream npm integrity, upstream tarball SHA-256, MIT license SHA-256 and a deterministic patched-tree SHA-256.
- The legacy-named dependency exception policy now requires `exceptions: []`, a completely clean audit, exact lock/override/provenance digests and hostile tests. It cannot allowlist an advisory.
- SBOM validation understands the lockfile's local `vendor/` link and still rejects missing or graph-drifted Metro edges.

## Verification

All release-relevant checks ran with Node `v22.13.0` / npm `11.5.1` unless stated otherwise.

| Gate | Result |
| --- | --- |
| Fresh `npm ci --prefix shared` + `npm ci --prefix mobile` | PASS; 1,124 mobile packages installed |
| `npm ls --prefix mobile image-size --all` | PASS; direct and Metro edges both resolve `2.0.3-neryth.0 -> ./vendor/image-size` |
| `npm audit --prefix mobile --audit-level=high` | PASS; `0` total vulnerabilities |
| Focused malicious/legitimate/Metro regression | PASS; `6/6`, `0` skip |
| Shared tests | PASS; `23/23`, `0` skip |
| Mobile unit/kernel/component | PASS; `2/2 + 231/231 + 55/55`, `0` skip |
| Mobile contract tests | PASS; `68/68`, `0` skip |
| Android debug/release/runner/native hostile suite | PASS; `99/99`, `0` skip |
| Mobile typecheck | PASS |
| Mobile lint | PASS; vendored upstream runtime is excluded from product lint while its behavior/digest is contract-tested |
| Bundled asset verifier | PASS; 10 manifest-bound assets |
| Production E2E boundary verifier | PASS |
| Android Expo export | PASS; 1 Hermes bundle, 29 files |
| iOS Expo export | PASS; 1 Hermes bundle, 25 files |
| Task 7 commissioning/security gate | PASS; clean mobile audit, 1,046-component SBOM, attestation and privacy parity |

Unique Task 22 regression total after remediation: `478 PASS`, `0 FAIL`, `0 SKIP` (`23` shared + `288` mobile unit/kernel/component + `68` contracts + `99` native hostile).

`expo export --platform all` also attempted web export and failed because this native client intentionally does not depend on `react-native-web`. Android and iOS exports were then run separately and passed; no web runtime dependency was added to disguise the native scope.

## Remaining risk

- No upstream patched `image-size` version is currently identified by the two advisories. Neryth owns maintenance of this private fork until a vetted upstream release can replace it.
- `npm audit` considers the fork outside the advisory range by version; the security claim therefore relies on the committed progress/bounds patch, malicious subprocess tests, Metro-boundary test and patched-tree digest, not on audit output alone.
- The source/build-chain finding is closed locally. Physical-device behavior, signed IPA/AAB/APK evidence, store binary scanning and store submission remain separate blocked release gates.
- No production, provider, DNS, store or real-user mutation was performed.
