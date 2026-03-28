# /fix-rate-limit — Phase 1.2

**Agent:** neryth_cybersec
**Phase:** 1 (Security Hardening)
**Estimated Time:** 1h

## Objective
Fix the API key rate bucket memory leak in `backend/src/middleware/apiKeyAuth.ts`.

## Current Problem
The `rateBuckets` Map stores per-key rate tracking entries but never removes expired ones. Over time, this grows unbounded and will cause an OOM crash.

## Implementation

### 1. Add Periodic Cleanup
```typescript
// Every 5 minutes, remove buckets where lastRequest is older than the rate window
const CLEANUP_INTERVAL = 5 * 60 * 1000; // 5 minutes
const BUCKET_TTL = 15 * 60 * 1000; // 15 minutes (match rate window)

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (now - bucket.lastRequest > BUCKET_TTL) {
      rateBuckets.delete(key);
    }
  }
}, CLEANUP_INTERVAL);
```

### 2. Add Bucket Size Limit
```typescript
const MAX_BUCKETS = 10000;

// Before adding new bucket, check size
if (rateBuckets.size >= MAX_BUCKETS) {
  // Remove oldest entries
  const sorted = [...rateBuckets.entries()].sort((a, b) => a[1].lastRequest - b[1].lastRequest);
  for (let i = 0; i < sorted.length / 2; i++) {
    rateBuckets.delete(sorted[i][0]);
  }
}
```

### 3. Add Monitoring
Log when buckets are cleaned and how many were removed. Add a metric to health endpoint.

### Files to Modify
- `backend/src/middleware/apiKeyAuth.ts`
- Optionally `backend/src/routes/health.ts` (add bucket count to health response)

## Validation
- Build passes
- API key auth tests still pass
- Memory usage stable under sustained load
