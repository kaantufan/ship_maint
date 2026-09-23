# Q01–Q50 scenario matrix (source evidence vs unresolved gates)

Evidence does not transfer across source, native, database, physical-device, or participant domains. `Source` below means recorded source checks only, not a claim that every scenario was individually executed. All12 canonical runs have ended; see native-runs.md. Android tablet passed10 UI stages repeatedly through e85e6ad but failed exact stored-payload hash verification. Android phone and iOS phone/tablet remain incomplete. No complete Q scenario is promoted to PASS from UI-only success.

| ID | Original-plan scenario / acceptance | Source evidence | Native / DB / participant residual |
|---|---|---|---|
| Q01 | Open card/read procedure; no work/time/record starts | Presentation/source review; no per-case result | Native task-flow run required |
| Q02 | Duplicate submit is guarded/idempotent | Existing contracts only | Native + isolated DB receipt |
| Q03 | Pending answer guard and persistence semantics | Source contracts | Native + DB |
| Q04 | Durable answer/photo survives kill/relaunch | Not established | Native + isolated DB; Android run partial, failed overall |
| Q05 | QUEUED is not accepted/applied | Receipt state source contracts | Native + DB |
| Q06 | Mixed receipt batch shows partial truth | Source state mapping | Native + DB |
| Q07 | Scope change invalidates content during motion | Source review/tests; not physical | Native race |
| Q08 | Logout/revoke clears prior-scope content | Fail-closed source behavior | Native auth/session |
| Q09 | Expired lease blocks mutation | Source policy only | Native + DB/time authority |
| Q10 | Assignment/list scope is correct | Source boundary checks | Native + fixture DB |
| Q11 | QR resolves permitted asset only | Source boundary review | Native camera + fixture DB |
| Q12 | VIEWER/REQUESTER role limits and privacy | Source contracts | Native + isolated DB |
| Q13 | REQUESTER opens another person's request; own-request privacy must hold | Source role/query contracts | API + component verification of complete scenario remains open |
| Q14 | Stale supervisor data requires refresh | Not individually established | Native + DB |
| Q15 | Capture owner survives navigation/scope changes | Source ownership review | Native physical camera |
| Q16 | Invalid evidence/storage/permission failure is honest | Source guards | Native device/storage |
| Q17 | Real-router reauthentication race | No real credential flow | Native auth, credentials/API origin unavailable |
| Q18 | Android 100 rapid transitions, no stale/duplicate effects | Not established | Physical Android stress not run; canonical10-flow UI is not100-transition proof |
| Q19 | Short viewport, keyboard, landscape remain usable | Source responsive checks only | Native device matrix |
| Q20 | Kill switch mid-operation preserves safe state | Source boundary review | Native + API/DB |
| Q21 | Stale motion preference query cannot overwrite newer event | Provider race tests | Native lifecycle confirmation |
| Q22 | Live OS reduced-motion change | Source provider behavior | Physical iOS/Android |
| Q23 | App-level reduce cannot be overridden by system | Source policy/contracts | Native settings verification |
| Q24 | Screen reader card/detail/panel/back has one content tree and correct focus | Not device-verified | Physical VoiceOver and TalkBack |
| Q25 | Rapid checklist status changes do not flood announcements | Not device-verified | Physical screen-reader testing |
| Q26 | Large text (200%) preserves critical content | Not complete | Native device verification |
| Q27 | RTL layout/action order | Locale/source checks only | Native RTL visual/interaction |
| Q28 | Password manager/autofill and keyboard | Sign-in smoke failed closed | Native credentials/API origin required |
| Q29 | Empty/loading/stale/error states are understandable | Source review/tests partial | Native/API fixtures |
| Q30 | Query limit and list completeness are not misrepresented | Source implementation review | Native/API dataset |
| Q31 | 500-row release performance profile | Not run | Native profiler/release binary |
| Q32 | 20/50 checklist navigation and user comparison | Component/kernel suite; no user study | Native + participants |
| Q33 | Camera denied/unavailable has manual alternative | Source guard review | Native camera/device |
| Q34 | External/malformed QR URL never opens unsafely | Source contracts | Native camera/device |
| Q35 | Request timeout preserves honest online-only state | Source review | Native + API/DB |
| Q36 | Unsupported offline writes are blocked, not promised | Source contract | Native + DB |
| Q37 | Background/resume preserves queued work | Source tests partial | Native + isolated DB |
| Q38 | Network flapping does not duplicate or misstate queue | Source contracts partial | Native + DB + profiler |
| Q39 | Signed upgrade preserves pending data | Not tested; unsigned builds only | Signed native binary + isolated DB |
| Q40 | Rollback preserves pending data | Not tested | Signed native binary + isolated DB |
| Q41 | Light/dark/pressed/error contrast | Source token review only | Measured native contrast |
| Q42 | Critical actions available without gestures | Source interaction review | Native accessibility check |
| Q43 | Equipment operational state is not inferred from receipt | Explicit copy warning / contracts | Native comprehension test |
| Q44 | Record status meaning understood | Precise labels; no participants | Participant comprehension study |
| Q45 | Sector/facility transition clears old scope safely | Source scope behavior | Native + isolated DB |
| Q46 | Clock manipulation cannot alter authority/lease | Source architecture boundary only | Native + DB/time tests |
| Q47 | APNs/FCM revoked/expired delivery behavior | Not tested | Real provider/device credentials |
| Q48 | Pending account deletion is not presented completed | Source review | Native/API state fixture |
| Q49 | Two-party shift handover correctness | Plan only; no study | Participants + native workflow |
| Q50 | Motion task comparison improves neither safety nor task truth by assumption | T02 A/B/C browser studies only | Native comparison + participants |

**Gate summary:** mobile source6+1375+443+182 and harness347 passed. Final backend at e85e6ad:6,119 passed/139 skipped, no worker error. Canonical Android tablet UI10/10 passed, but stored completion JSONB hash mismatch is unresolved. iOS101 input, TLS/toolchain/version and tablet AutoFill setup remain open. Physical accessibility/performance, provider, pilot, signed upgrade/rollback and store gates are not run. No Q row alone authorizes release.
