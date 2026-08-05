# Mobile Task 5B Report — Secure Evidence and P0 Work Execution Slice

Date: 2026-08-05
Scope: mobile-only implementation on `codex/mobile-app-v1`
Status: implementation candidate; this report does not mark Task 5 or store release complete

## Implemented

- Added camera-only native dependencies and permission configuration. Microphone, media-library, barcode, tracking, and cleartext access remain disabled.
- Added a private evidence pipeline that re-encodes JPEG input, rejects EXIF/GPS/XMP/IPTC residue, hashes plaintext, encrypts with native AES-256-GCM, and stores only ciphertext below the backup-excluded app-private evidence root.
- Added per-company/principal vault-key isolation using this-device-only SecureStore protection. Concurrent first-use key creation is serialized; an absent key is never regenerated over existing evidence.
- Added crash-consistent evidence manifests. The scoped STAGING manifest commits before ciphertext is written; recovery deletes only exact manifest-owned staging/promoted files and quarantines the row.
- Added stable attachment initialization identity (`clientEvidenceId` and `idempotencyKey`) and an opaque attachment upload adapter. Provider URLs remain ephemeral and are never returned to persistent callers.
- Added the P0 task runner: cached My Work card, start, three inline binary checklist items, numeric meter, camera evidence, pause/resume, review, offline device submission, receipt states, and conflict correction.
- Preserved the receipt boundary: local submission is `PENDING_EVIDENCE`; it becomes `QUEUED` only after an opaque remotely available attachment can be referenced. `ACCEPTED` remains distinct from `APPLIED`.
- Added crash recovery between durable Task 5A batch sealing and draft update. Seven stable operation IDs are stored before sealing; a relaunch recovers the same batch without duplicate domain operations. Partial/mixed recovery fails closed.
- Added 11-locale key/placeholder parity for the slice, including production-quality EN/TR/AR strings and RTL-safe text/layout primitives.
- Added secure unlock, evidence camera, sync receipt, role-denial, offline-no-cache, and explicit development-fixture states. Production routing does not claim a wired runtime and shows offline-no-cache until composition is implemented.

## Verification

- `npm run typecheck` — PASS.
- `npm run lint` — PASS, zero warnings.
- `npm test` — PASS: 2 unit, 88 kernel, and 20 component tests.
- `npm run test:contract` — PASS: 33/33.
- `npx expo-doctor` — PASS: 20/20.
- `git diff --check` — PASS.
- Clean Expo prebuild — PASS before the final TypeScript-only crash-consistency patch.
- Generated iOS AppDelegate Swift parser check — PASS before the final TypeScript-only crash-consistency patch.
- `npm audit --audit-level=high` — PASS for high/critical; 11 moderate transitive Expo toolchain advisories remain. The available forced remediation would downgrade Expo and is not safe for this branch.

Hostile coverage includes metadata leakage, spoofed/truncated JPEGs, low storage, evicted cache, encryption failure, missing key with existing evidence, concurrent key creation, manifest/write/promote interruption boundaries, scoped orphan cleanup, stable attachment-init retry identity, process kill after durable journal commit, duplicate-free batch recovery, partial recovery failure, VIEWER/REQUESTER mutation denial, and ACCEPTED/APPLIED separation.

## Explicit Boundaries

- Production route composition for authoritative auth, vault opening, cached work hydration, evidence upload, and sync scheduling is not wired in this slice. The development fixture is visibly labeled and production fails honestly to offline-no-cache.
- The attachment transport is an interface; real Task 4 HTTP/provider/malware-scanner integration was not exercised here.
- Multipart uploads with more than one part fail closed until the server intent contract carries byte ranges. No incorrect whole-file-per-part upload is attempted.
- Physical iOS/Android camera, permission revocation, ENOSPC, SecureStore, AES-GCM, SQLCipher, process-kill, screen-reader, 200% text, RTL, and offline-to-online convergence tests were not run on real devices.
- Signed AAB/IPA, EAS preview builds, signing, TestFlight/Play internal distribution, store submission, load targets, and the 8/10 pilot usability gate were not run.
- The implementation does not claim physical lost-device recovery for unsynchronized data.

## Follow-up Gate

Wire the production runtime composition and real attachment transport, then run the device matrix, signed preview builds, backend/full-repository gates, security review, and read-only Neryth quality gate before advancing Task 5 or store readiness.
