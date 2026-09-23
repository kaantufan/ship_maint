# Decision log — problem → impact → decision → validation

## D01 — Isolate authoritative source
- Problem: obsolete main/mobile paths and pre-existing staged work create source ambiguity.
- Impact: edits could damage user work or validate the wrong app.
- Decision: presentation implementation is isolated in its native-source worktree; detached gates worktree is distinct; preserve all dirty/evidence state.
- Validation: implementation source commit `a8a8e8f9034efe26abd7c3128cb9c54fdafeb36d` (38 presentation-only files); latest source `364385901dfae74edf97e8702abd841cebdafaec`; no backend/runtime/schema/query changes.

## D02 — Field Focus / Guided Procedure / Operations Compact
- Problem: task hierarchy and first-row priority cues risk misleading users.
- Impact: users may select the wrong work or infer unsupported urgency.
- Decision: A Field Focus main surface, B Guided Procedure in execution, C compact comparison; preserve route identities; no invented priority or pagination.
- Validation: three browser presentation studies in T02; not native or participant research. Matrix Q rows remain open as applicable.

## D03 — Theme control placement
- Problem: global theme access competes with operational surface.
- Impact: moving/removing it risks settings discoverability and unauthenticated access.
- Decision: deliberately settings-only placement; preserve global toggle while unauthenticated; `MorePanel`104 and `AccountSettingsCard` controls 53–56 remain unchanged.
- Validation: reviewer concern resolved by source inspection; no user preference study claimed.

## D04 — Motion semantics and limits
- Problem: dramatic shared-element motion is risky with native stack guard, lifecycle, accessibility, and draft ownership.
- Impact: duplicate content, stale scope, or animation-driven domain side effects could mislead or lose work.
- Decision: existing implementation is same-screen card-list/runner shape+opacity only; no measured geometry morph, overlay, exit retention, or domain callbacks. Preserve Android `animation: none`; fail closed for unknown preference; provider handles event/query races, busy merge and no replay.
- Validation: source/provider contracts; physical 100-transition and cancellation evidence remain open. This is not proof of smooth native interaction.

## D05 — Receipt language
- Problem: generic “pending/applied” language conflates local, queued, accepted, and applied states.
- Impact: users could mistake transfer for operational completion.
- Decision: precise 11-locale labels, unknown fail-closed, explicit operational-safety warning; do not treat `QUEUED`/`ACCEPTED` as `APPLIED` or work complete.
- Validation: source contracts, locale checks and eight focused locale/native-copy contracts passed; Android `a8a8e8f` failed an obsolete exact-copy assertion while finding the applied receipt; `3643859` fixes the matcher without weakening identity. Reconnect subsequently passed on Android phone and tablet. Final DB hash failure remains an independent blocker.

## D06 — Preview versus deliverable
- Problem: browser preview previously suggested unavailable camera/queue capability.
- Impact: demo could imply production behavior not present.
- Decision: camera and queue remain disabled in preview; native sources are deliverable; preview is not native acceptance evidence.
- Validation: source/preview checks; physical capture/queue paths remain matrix gates.

## D07 — Native/release gate authority
- Problem: sign-in and release gates fail closed without credential/API origin; cleanup/migration authority was previously unclear.
- Impact: bypassing could expose data or destroy unrelated state; builds alone would be misreported as native success.
- Decision: user authorizes only isolated harness-owned local PostgreSQL migration/synthetic fixtures and authenticated cleanup of its own rows/containers/sims/generated dirs. Production/existing sims/userdata/store remain forbidden. Never bypass recovery or claim device signing.
- Validation: all12 canonical runs are now closed, with all cleanup status codes0 and source/redaction checks true. See native-runs.md. Android tablet passed10 UI stages but failed exact DB hash verification; iOS phone reached actual meter entry after valid simulator signing; iPad AutoFill setup is phone-only and remains blocked. No general native PASS.

## D08 — Backend quality truth
- Problem: a broadly passing suite coexists with reproducible expiration failure and worker timeout.
- Impact: “backend green” would overstate reliability.
- Decision: preserve the original failed logs; fix only the API-key test clock with a frozen/restored Date at its original August12 fixture baseline. Keep past-expiration rejection and real API authorization unchanged.
- Validation: focused4/4 then full Node22 backend6,117 passed/139 skipped, with no worker error in the new run. Backend lint/typecheck/build passed. This is not PostgreSQL/native receipt acceptance.

## D09 — Native environment and diagnostics
- Problem: Desktop/iCloud framework metadata broke iOS CodeSign; later meter failures lacked a failure-time image, and tablet capture automation assumed its button was onscreen.
- Impact: no defensible root cause from missing evidence; blindly increasing timeouts or weakening assertions would hide real failures.
- Decision: use a new clean temporary worktree, not xattr clearing; retain bounded post-sign-in iOS meter checkpoints and later failure metadata; scroll to the exact camera action without changing its handler or security policy.
- Validation: clean temporary iOS build and simulator signature passed at3643859; meter assertion still failed. New347-test harness suite passed. Android tablet at43ca9ae passed all10 UI flows after exact scrolling; final payload hash check stayed enforced and failed. Later iOS diagnostic run hit TLS/toolchain before reaching the checkpoint; do not claim a screenshot exists.

## D10 — Do not downgrade the operation-hash gate
- Problem: Android tablet UI success is contradicted by the final `OPERATION_PAYLOAD_HASH` verification.
- Impact: an attractive UI would otherwise conceal an unresolved audit/data-integrity discrepancy.
- Decision: retain full canonical hash comparison. Do not treat the separate full-wire batch digest limitation as justification to remove operation hashing.
- Validation: verifier and backend canonicalization algorithms were read; operation payload/hash are persisted together. Value-free diagnostics now identify actual stored JSONB mismatch in completion submissions, not only ORM read projection. Precise write/serialization cause remains unknown; no production data-model fix was guessed. See payload-hash-investigation.md. Overall decision remains NO-GO.

## D11 — Isolate JSON numeric conversion without changing production
- Problem: the native gate shows a stored-payload hash mismatch, but repeating full UI flows cannot localize the persistence transformation.
- User impact: a rounding/data-fidelity issue could be hidden by changing hash expectations instead of preserving the accepted record.
- Decision: use fresh owned tmpfs PostgreSQL with the actual generated Prisma model and synthetic scalar-table mirror. Observe unchanged native-engine input, engine SQL parameters, independent psql readback, an unhooked transaction, and exact JSON-text controls. No app/schema/hash change.
- Validation: initial8-vector probe2 mismatches; expanded10-vector probe3 mismatches; two repetitions at committed probe b9c65f3 reproduce exactly samples5/7/8. Every control preserves the expected boundary, both6-test evidence runs pass, all4 containers cleaned. Confirmed observed cause: pinned native engine JSON-field numeric write conversion, not PostgreSQL normalization or readback. Internal Rust instruction and historical exact row values are not claimed. Integrity remains failed; release NO-GO.
