# Backend test directory layout

## Convention (V7.2 standard)

- **Unit tests**: co-located next to source file (`X.test.ts` for `X.ts`)
  - Example: `src/utils/errors.test.ts` tests `src/utils/errors.ts`
  - Example: `src/middleware/auth.test.ts` tests `src/middleware/auth.ts`

- **Integration tests** (cross-module, multiple services, or production smoke):
  live in this `__tests__/` directory (or `__tests__/integration/`)

- **Helpers + fixtures**: `__tests__/helpers/`
  - `mockPrisma.ts` — tenant-scoped Prisma mock
  - `mockExpress.ts` — Express req/res mocks
  - `factories.ts` — test data factories
  - `routeTestHelper.ts` — route test helpers
  - `index.ts` — re-exports

## Files in this directory

| File | Classification | Notes |
|------|---------------|-------|
| `setup.ts` | Shared setup | Global test hooks |
| `schemaSnapshots.test.ts` | Integration | API response schema contract (cross-cutting) |
| `tenantIsolation.appSubdomain.test.ts` | Integration | Cross-tenant subdomain isolation |
| `tenantPrisma.transaction.test.ts` | Integration | Tenant Prisma transaction semantics |
| `tenantPrisma.upsert.test.ts` | Integration | Tenant Prisma upsert semantics |
| `vectorSearch.tenantIsolation.test.ts` | Integration | RAG vector search tenant isolation |
| `phase2.integration.test.ts` | Integration | Phase 2 migration integration tests |
| `integration/` | Integration suite | Full integration test suite (RBAC, AI-RAG, facilities, smoke) |
| `helpers/` | Shared fixtures | Mocks, factories, test helpers |
