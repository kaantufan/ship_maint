# Task 37 — Browser/mobile/integration E2E manifest

- Candidate SHA: `6c423db7af124986560ed8f62983bde99fb4b2f6`
- Status: `PARTIAL_STATIC_ONLY`

The release manifest is present at `tests/e2e/release-suite-manifest.json` and
contains deterministic phase/runner/project/file/title identities for auth,
tenant/facility/RBAC, AI/RAG, mail, offline, accessibility and integration
journeys. Static accessibility contract execution passed **1/1**, with the
guarded axe browser test **skipped** because disposable admin credentials and a
loopback seeded backend were not supplied.

No full `npm run test:e2e` acceptance was claimed: this session did not start a
disposable API/database stack, seed real credentials, or mutate provider data.
Native convergence and signed-build journeys remain external Task 22–24 gates.
