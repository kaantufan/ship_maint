# Local Hardening Context

Analysis ID: `hardening_20260805_mobile_production_state_boundaries`
Local source root: `/Users/kaantufan/Desktop/neryth-mobile-v1`
Inspected revision at intake: `6f71179960bc596d4813c8be1217688943f249b1`
Evidence collection digest: `53bfb6356c0aa2b323f8a02deef547540a6542861fe7bf4c30820141d492574e`
Source drift: `present` — other Task 6 implementation work changed mobile/backend files while this planning-only portfolio was authored. Refresh all hashes and re-review the affected boundaries before implementation.

## Evidence registry

The collection digest is SHA-256 over the following newline-terminated `path digest` inventory in this exact order:

| ID | Repository-relative artifact | SHA-256 at inspection | Establishes |
|---|---|---|---|
| E001 | `backend/src/socket/socketServer.ts` | `202e5e225e663954eeba1181e7f3f3d1909b1f8333fe32303feb985d191f01f2` | Realtime socket/session/room/rate state is process-local; no distributed adapter is installed in the inspected boundary. |
| E002 | `backend/src/config/database.ts` | `6dfea8d1b83dba7660e477c10137d15212454f691f8048999762948866604b57` | Prisma opens a direct database connection pool; no PgBouncer boundary is evidenced. |
| E003 | `backend/src/services/storageService.ts` | `2ca48e2eaab79b0628fe6ff4ea6d717fc4e0dd1c577168d52b9864ad1610d5ff` | S3-compatible storage exists with a local fallback; production object-store commissioning is not proven. |
| E004 | `backend/src/services/cacheInvalidator.ts` | `69035928ed54b3a68f522206b862a3ee91335498bc02e623252d788e8a0a71be` | Redis Pub/Sub is used for cache/revocation invalidation, not as a complete Socket.IO state boundary. |
| E005 | `backend/src/queues/index.ts` | `e0c619d0e250b51f9b2c7f8e39675c1ed47f9fd22649cfccb3735e6f83b5d3e2` | Queue infrastructure exists, but HA Redis and distributed worker commissioning are deployment concerns. |
| E006 | `docs/superpowers/plans/2026-08-04-neryth-mobile-v1-implementation.md` | `073f317195f26ff1d669cb90241fc74b64e0cf9239f33b397795e358a4e7ef41` | Task 7 requires a separate production change set and distributed-capacity evidence. |
| E007 | `.superpowers/sdd/mobile-task-5a-offline-evidence-report.md` | `4f0a2037305e2e2dfed0428e7fb1b040bfe142ff0f2dbbb2470f22849f6d9cea` | Offline/evidence focused tests passed, while physical-device secure-storage/database checks remained external. |
| E008 | `.superpowers/sdd/mobile-task-5b-native-shell-report.md` | `b1356e6b022c2e07d2998252200c39ffcf2d246420aaf51d1e634c78e5182c9b` | Native shell tests passed, but production composition and device commissioning were not proven. |

## Collection-digest reproduction

```text
backend/src/socket/socketServer.ts 202e5e225e663954eeba1181e7f3f3d1909b1f8333fe32303feb985d191f01f2
backend/src/config/database.ts 6dfea8d1b83dba7660e477c10137d15212454f691f8048999762948866604b57
backend/src/services/storageService.ts 2ca48e2eaab79b0628fe6ff4ea6d717fc4e0dd1c577168d52b9864ad1610d5ff
backend/src/services/cacheInvalidator.ts 69035928ed54b3a68f522206b862a3ee91335498bc02e623252d788e8a0a71be
backend/src/queues/index.ts e0c619d0e250b51f9b2c7f8e39675c1ed47f9fd22649cfccb3735e6f83b5d3e2
docs/superpowers/plans/2026-08-04-neryth-mobile-v1-implementation.md 073f317195f26ff1d669cb90241fc74b64e0cf9239f33b397795e358a4e7ef41
.superpowers/sdd/mobile-task-5a-offline-evidence-report.md 4f0a2037305e2e2dfed0428e7fb1b040bfe142ff0f2dbbb2470f22849f6d9cea
.superpowers/sdd/mobile-task-5b-native-shell-report.md b1356e6b022c2e07d2998252200c39ffcf2d246420aaf51d1e634c78e5182c9b
```

## External references used as design constraints

- Socket.IO Redis adapter and multiple-node documentation
- Prisma PgBouncer documentation, with an explicit version-rehearsal caveat because current upstream guidance targets newer Prisma than this repository
- BullMQ production guidance
- k6 arrival-rate, large-test, and distributed-test guidance

These references inform options; they are not runtime proof for Neryth.
