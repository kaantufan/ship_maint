# Neryth offline support matrix — 12 Aug 2026

Status: **CONTRACT_FROZEN / EVIDENCE-BOUNDED**

This matrix is the product-language boundary for offline behavior. It separates
the browser PWA from the native mobile client; a capability observed in native
code must not be advertised as a browser capability.

| Capability | Web PWA | Native mobile |
| --- | --- | --- |
| App shell/start | Yes; a last shell may be shown within the navigation cache TTL | Yes |
| Last authorized read snapshot | Limited (principal-bound, TTL-bound) | Yes (encrypted evidence pending) |
| Local form draft | Non-sensitive fields only (principal/session-bound command intent) | Yes (encrypted evidence pending) |
| Work-order/checklist mutation offline | No (`ONLINE_REQUIRED`) | Yes |
| Photo/evidence offline | No | Yes (encrypted evidence pending) |
| Conflict resolution | Display/retry only | Legacy last-write-wins; full protocol evidence pending |
| Background sync | No guarantee | OS/network-triggered bounded retry |

## Web PWA rules

- API requests are `NetworkOnly`; a browser service worker must not cache or
  replay authenticated `POST`, `PUT`, `PATCH`, or `DELETE` requests.
- Every browser mutation checks `ONLINE_REQUIRED` at request time. An offline
  submit is an explicit error, not a local queue, optimistic success, or replay
  promise.
- Read snapshots are low-sensitivity view models only, keyed by the active
  `(companyId, userId)` principal and bounded by a short TTL. Logout, principal
  change, facility change, disable, and schema migration must not expose a prior
  principal's snapshot.
- Browser drafts/command intents may contain only bounded non-sensitive fields;
  they are not evidence uploads and do not authorize a server mutation. Passwords,
  reset/verification secrets, access tokens, private documents, costs, and
  evidence binaries are prohibited.
- Browser conflict handling is display/retry guidance. It does not merge or
  silently replay an offline write.

## Native mobile rules

- Native code may create and edit local work orders, comments, and photos, then
  sync them when connectivity returns. This is the only mutation-Yes surface in
  this matrix.
- Current repository evidence shows WatermelonDB local records and a bounded
  network-triggered sync loop. At-rest encryption, device reset, logout fencing,
  tenant/facility binding, and a versioned full conflict protocol require a
  separate device/runtime gate; this document does not claim those gates passed.
- Native behavior must not be used to justify a web PWA offline-mutation claim.

## Evidence anchors

| Boundary | Static source evidence |
| --- | --- |
| Browser online-only mutation | `frontend/src/db/offlinePolicy.ts`, `frontend/src/db/syncEngine.ts`, `frontend/src/services/client.ts` |
| Browser API/service-worker cache boundary | `frontend/vite.config.ts` (`/api/` → `NetworkOnly`) |
| Browser principal/TTL cache and legacy quarantine | `frontend/src/db/offlineDatabase.ts`, `frontend/src/lib/principalStorage.ts` |
| Browser offline UI | `frontend/src/components/OfflineBanner.tsx`, `frontend/src/i18n/locales/en.json` (`updatePrompt.offlineBody`, `offline.*`) |
| Native local mutation records | `mobile/src/database/schema.ts`, `mobile/src/screens/CreateWorkOrderScreen.tsx`, `mobile/src/components/PhotoCapture.tsx` |
| Native sync and retry trigger | `mobile/src/services/sync.ts`, `mobile/src/hooks/useSync.ts`, `mobile/src/hooks/useNetworkStatus.ts` |

## Claim guard

Run `node scripts/check-offline-claims.cjs`. The checker fails closed when a
browser-facing string claims that work orders, photos, or arbitrary changes can
be created/stored/synced without connectivity. Existing broad copy is recorded
as a finding until the help/UI surface is narrowed to this matrix.

No browser, device, encrypted-storage, or production sync evidence is implied by
this static matrix. The report for this task records exactly which runtime gates
were unavailable.
