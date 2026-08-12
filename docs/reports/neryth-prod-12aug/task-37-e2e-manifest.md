# Task 37 — Browser/mobile/integration E2E manifest

- Final implementation SHA: `1356eb9fef93a4547819d1cccffa6ddc1dc302ea`
- Collection checkpoint: `c84c0123085705a8ef90cc7b15d7924be7dd1a26`
- Status: `COLLECTION_PASS / EXECUTION_BLOCKED`

`tests/e2e/release-suite-manifest.json` contains 43 groups and 210 exact test
identities: focused 5, browser full 47, PostgreSQL isolation 120 and AI/RAG 38.
Every expected status is passed; allowed skips are zero. Conditional Playwright
skips introduced in the release diff were removed in favor of fail-fast guarded
preconditions.

The exact collection passed, but this sandbox cannot bind a loopback listener or
access the local Docker API. Consequently no final 47/47 browser, 120/120
isolation, 38/38 AI/RAG or cleanup-zero runtime receipt exists. Static collection
is not promoted to E2E evidence. Native convergence and signed-build journeys
remain external Task 22–24 gates.
