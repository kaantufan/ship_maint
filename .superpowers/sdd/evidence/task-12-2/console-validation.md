# Task 12.2 console validation

Final production bundle: `frontend/dist/assets/Inventory-BynCfdhw.js` (SHA-256 `cc1c36daf449b9361e844429d9997e62e858aa2352dd0e738ef7bc55ab0655a6`).

| Phase | Errors | Warnings | Result |
|---|---:|---:|---|
| Normal inventory | 0 | 0 | Inventory and mutation controls visible. |
| Injected capability 503 | 2 expected network errors | 0 | Mutations fail closed; retry alert visible. |
| Injected facility 503 | 2 expected network errors | 0 | Facility-bound reads/writes fail closed; stale inventory hidden. |
| Routes restored | 0 | 0 | Alerts gone; inventory, facilities, and New Item restored. |

The exact browser messages and UI assertions are preserved in `console-transcript.json`. No React warning, page exception, unhandled rejection, or post-restore console message occurred.
