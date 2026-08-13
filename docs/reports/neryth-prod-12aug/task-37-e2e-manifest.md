# Task 37 — browser/mobile/integration E2E manifest

- Guarded runtime checkpoint: `533d42cb00ee8fb4e568a82366a7f769af8e1dec`
- Mobile receipt checkpoint: `6ac0d5566cf5876a9d8a26a18e304433da90b927`
- Status: `LOCAL_RUNTIME_PASS / NATIVE_EXTERNAL`

The release manifest contains 43 groups and 211 identities:

- focused: 5/5
- browser: 48/48
- PostgreSQL isolation: 120/120
- AI/RAG: 38/38
- expected skips: 0

The guarded run also proved 63 migrations, pending-zero, the constrained
application role and cleanup zero. Facility selector and login settlement use
bounded 10-second fail-closed assertions with one click; there is no retry
loop, forced click, sleep or conditional skip.

The separate exact mobile receipt passed local type/lint and 2 unit,
231 kernel, 55 component and 69 contract tests. It deliberately remains
`BLOCKED_DEVICE` with `releaseAllowed:false`; physical devices, signed
artifacts and stores are external.
