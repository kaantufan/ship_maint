# Native verifier device-identity diagnosis

Source `6a6d12bb`, run `8c8d1662721f7f3b735220dac6cb5e84`, passed all10 UI scenarios and all four public startup transitions. The final verifier failed with a generic device identity message. The three scenario checks run in order: baseline, multipartConflict, approval. Their partial outputs are not individually retained, so neither the failing scenario nor earlier scenario success can be inferred from that generic failure.

Production logout explicitly calls `revokeDevice(..., 'LOGOUT')`, which sets the device inactive and records revocation. The iOS UI explicitly logs out after scenario03,06b and07. This suggests a historical-evidence versus final-device-lifecycle mismatch, but the actual failing predicate must be observed before changing any verification contract.

The diagnostic change retains the exact original acceptance predicate and queries. It adds only a selected revocation-reason field for classification, then emits an allowlisted scenario and a fixed enum for empty/multiple device sets, unsupported/mismatched platform, missing row, logout, inactive/revoked or inconsistent state. Unknown input strings are never interpolated. Malformed counts/dates cannot be labelled a valid identity or proven logout. The parent records fixed START/PASS/FAILED breadcrumbs and preserves the verifier's nonzero exit status.

Primary validation on Node22.13.0:28 fixture-contract tests passed; backend typecheck and lint passed. An adversarial malformed-metadata test was first red, then green. No inactive or multiple-device acceptance, row repair, production logout change, or reinterpretation of old receipts was introduced. Native observation is still required.
