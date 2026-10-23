# Security evidence index

Reviewed/imported: **2026-10-23**. No new security scan, live probe, authenticated test, remediation, or production connection was performed during this documentation task.

## Latest OpenChamber report

[Redacted original report, October 9–10](2026-10-10-openchamber-security-report.redacted.md) · [recovery provenance](2026-10-10-openchamber-provenance.json).

The temporary file `/tmp/neryth_hack/SECURITY_REPORT.md` no longer exists. Its exact OpenChamber/OpenCode write artifact was recovered read-only from local SQLite. Original report SHA-256 is `bb91371f59353285fca2c36f752a5886992a8bccdd14c19e048c269489695f53` (8,112 bytes / 95 lines). Original lines 64 and 66 contain credential/personal-data details and are completely redacted in the published copy. Raw credential values were not exported.

The source artifact part was created `2026-10-10T13:14:31.452Z` and updated `2026-10-10T13:15:09.847Z`. The actual write tool ran from `2026-10-10T13:15:09.830Z` to `2026-10-10T13:15:09.846Z`. The report itself states October 9–10. The session's later October 14 activity is not a new report/test date. The inspected session's Markdown write/edit metadata identifies this one report; other sessions are outside that claim.

**Status: REPORTED_UNTRIAGED.** The following severity labels belong to the original provider. They are not independently confirmed vulnerabilities or release approval.

| Report IDs | Reported severity | Assertions |
|---|---|---|
| Y-1 | High | CAPTCHA token replay |
| Y-2 | High | Tenant existence differences through public branding |
| Y-3 | High | CAPTCHA outcome variability |
| Y-4 | High | Email-verification error distinctions |
| O-1–O-4 | Medium | Public QR response contract; error-report limits; CSRF-cookie accessibility; input-policy errors |
| O-5–O-8 | Medium | Shared login IP quota; asset caching; public Sentry ingest; email acceptance |
| D-1–D-4 | Low | Method status; source-map SPA fallback; websocket fallback; admin-host SPA surface |
| D-5–D-7 | Low | Email DNS policy; route case; public locale metadata |

Total: 4 reported high, 8 medium, 7 low assertions. Public site keys, public Sentry DSNs, public translation files, and a JavaScript-readable double-submit CSRF cookie do not alone establish an exploitable vulnerability. Keep these as triage questions in the context of the actual implementation and observed impact.

The report records only `b1cccd64...`, not a full tested source SHA. Its black-box “NestJS” architecture inference disagrees with the Express source architecture; other inferred stack/attribution claims are likewise unverified. Authenticated tenant/facility/RBAC, SSRF, upload, token/refresh, and recovery checks are listed as a later plan. Do not report that plan as executed coverage. Referenced temporary logs/browser-cookie files were not recovered or imported, so the document's underlying probes were not independently reproduced.

## October 4 release/security evidence

[Release/security synopsis](2026-10-04-release-security-snapshot.md) · [audit summary](snapshots/2026-10-04/mobile-audit-summary.json) · [CI summary](snapshots/2026-10-04/ci-summary.json) · [preserved collector first failure](snapshots/2026-10-04/readonly-collector-first-fail.json) · [source manifest](external-evidence.json).

At candidate `2018e58c93a7919e5147c40bc1abaa1bc5643ca4`, the imported snapshot is **NO_GO_OPEN_GATES**. Mobile dependency audit reported 53 aggregate HIGH / 47 production HIGH, CI concluded failure, and Build/Docker were skipped. Local rehearsal/image/test passes in that packet retain their original local scope. These October 4 numbers were not refreshed against the registry or production on October 23.

Fresh predeploy/offsite ACK, recovery/storage cutover, pending migrations, authenticated/native/device/provider, signing/store, and final exact-source gates remain open in the handoff record. Scheduled backup ACK is not a fresh predeploy backup. A pushed draft candidate is not a deployed release.

## Older records and supersession

The root security audit, old production verdict, V7.2 closure narrative, V7.3 QA audit, and previous program-management/security indexes are historical inputs. They are cataloged rather than removed. Their PASS/CONDITIONAL PASS/closed claims do not supersede later failures. A different source's 52-HIGH graph snapshot is preserved separately from the candidate's later 53/47 measurement.

For any follow-up, resolve the tested environment and exact source, triage each assertion, preserve the first failure, and run only the authorized scope. Never use the presence of this index as authorization for live attacks or production changes.
