# Lost-device response and honest RPO disclosure

## The customer-facing truth

Neryth protects offline work on the device with platform-protected keys,
SQLCipher and encrypted private evidence storage. Those protections deliberately
make local data unrecoverable when the device and its device-only key are lost.

The recovery point for server data is the latest server-durable state:

- `APPLIED`: server mutation completed and local projection converged.
- `ACCEPTED`: server durably accepted the operation; processing/reconciliation
  may still be pending.
- `SYNCING`: transport is in progress; **not** a recovery point.
- `QUEUED`, `PENDING_EVIDENCE`, `LOCAL_DRAFT`: device-only; **not recoverable
  from Neryth if the device and key are lost**.

An offline authorization lease may be valid for at most 30 days. Therefore a
technician can have up to the work performed since the latest durable server
receipt—potentially a substantial portion of that offline window—at risk on a
lost device. The lease limit is not a backup and must never be marketed as one.

## Device-loss procedure

1. Record tenant, user, device label, last known time/facility, app version and
   last visible receipt state. Do not ask for or record tokens.
2. Through the audited backend/control-plane path, revoke the exact mobile
   device, refresh-token family and active session; disable its push tokens.
3. Disconnect realtime sockets after revocation commits. Bump/reissue current
   authorization snapshots and offline leases where the incident scope requires.
4. If theft or credential exposure is suspected, require password/MFA recovery
   through the existing account security process.
5. Ask the customer to use OS/MDM lost-device controls where available. Neryth
   does not claim it can remotely erase an offline device.
6. Inventory server-durable work by receipts/change feed. Classify every affected
   item as `APPLIED`, `ACCEPTED`, or absent. Do not infer acceptance from a local
   screenshot or user's memory.
7. Reassign/recreate missing tasks through normal manager workflows. Preserve an
   audit note that the original local evidence was unavailable due to device loss;
   never manufacture a photo, meter value, checklist answer or timestamp.
8. Enroll a replacement device with a new signing key and device ID. No old
   refresh token, vault key, evidence key or cursor is copied.

## Recovery behavior by state

| Last known local state | Server action | Replacement-device behavior | Operator wording |
| --- | --- | --- | --- |
| `APPLIED` | Rehydrate current server state | Safe to show current record/change feed | “Applied on server at …” |
| `ACCEPTED` | Poll/process durable batch, reconcile by receipt ID | Show received/pending until final receipt | “Server received; application still being verified” |
| `RETRYABLE` with server receipt | Follow receipt retry schedule | Reconcile from server only | “Server has a retryable result” |
| `CONFLICT` / `REJECTED` with receipt | Manager correction from server record | Show server decision; local draft may be unavailable | “Server decision retained; device-only edits may be lost” |
| `SYNCING` only | Search by canonical batch/op ID if available server-side | Treat as absent unless a durable receipt is found | “Transfer status alone is not receipt proof” |
| `QUEUED` / `PENDING_EVIDENCE` / `LOCAL_DRAFT` | No server recovery claim | Recreate work/evidence | “Saved only on the lost device; cannot be recovered by Neryth” |

## Local wipe and key-loss rules

- Remote revoke changes server authority but cannot prove offline bytes were
  erased. Risk remains until OS/MDM erase or device recovery confirms removal.
- Missing vault/evidence keys never trigger silent key regeneration over existing
  ciphertext. The app quarantines and requests recovery guidance.
- Logout with pending evidence freezes local records and preserves the evidence
  key; it does not quietly delete potentially unsynced customer work.
- Deleting a device record server-side must not delete shared tenant records or
  another principal's keys/tokens.
- Recovered devices remain revoked until explicit re-enrollment; do not restore
  their prior session because the finder could have copied online credentials.

## Pilot RPO evidence

Before pilot, rehearse on physical iOS and Android devices:

1. Create one item in each local/server state and record exact timestamps.
2. Remove network, kill the process, reboot, revoke remotely and simulate loss.
3. On a replacement device, prove only `ACCEPTED`/`APPLIED` server states return.
4. Recover the original device and prove revoked credentials cannot sync; pending
   local work is quarantined, visible and export/recovery behavior is explicit.
5. Reconcile counts/hashes and preserve a sanitized receipt with zero foreign or
   duplicate records.

Until this rehearsal is complete, device-loss RPO is `BLOCKED / NOT MEASURED`.
