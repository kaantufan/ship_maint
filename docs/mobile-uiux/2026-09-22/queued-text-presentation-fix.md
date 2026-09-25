# Immediate text presentation over serialized durable draft writes

## Reproduced defect

The native meter failure now reports a numeric non-fixture value, not an empty field or the clipboard-cleared marker. A focused component regression independently exposed a controlled-input lag: with the first draft persistence promise held pending, input events `1`, `10`, `101` left `meter-input.props.value` at `1`. The pinned Node22.13.0 test failed on `Expected: 101; Received: 1`. This confirms component state lag; it does not reconstruct the exact earlier native value or prove native IME behavior by itself.

## Bounded production change

Meter, comment and inventory-quantity controls receive immediate per-field presentation overlays. Each input event still enters the existing serialized persistence queue; no writes are dropped, debounced or coalesced. Field-local tickets prevent older success/failure completions from clearing newer text. Only the latest matching completion removes its overlay, exposing the durable draft or its existing rollback/error state. Quantities remain normalized by the original durable mutation.

`commitDraftUpdate` publishes `localDraft` before awaiting persistence, and the existing revision comparison favors it over older external props. Tests cover stale/intermediate parent props and genuinely newer same-scope snapshots around delayed completion. The runner session key additionally binds `workOrderId`; overlays do not carry into a replacement scope. Existing write-enabled/role/queue-transition guards block overlay installation as well as persistence. Existing mutation CAS, timestamp, pending-save/review and queue semantics remain authoritative.

## Validation evidence and acceptance

- Primary reproduced the red component test using the exact pinned Node binary and Jest's focused test selector.
- Expanded runner component tests:54 passed on pinned Node22.13.0, covering rapid meter input, clearing, latest failure rollback, earlier failure while newer writes remain pending, external snapshots, scope replacement, comment/quantity input and stale frozen-queue callbacks.
- Typecheck and focused ESLint passed in implementation review. Full application/harness and native validation remain required before completion.
- Equal-revision conflicting external snapshots retain the pre-existing authoritative-prop selection semantics; this change does not redefine revision authority.

No acceptance expected values, numeric precision rules, tenant/facility/lease guards, native privacy protection or server persistence code was changed. The camera hash still requires actual application/upload/stored-object equality in a fresh canonical run.
