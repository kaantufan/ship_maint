# Task 12.2 console validation

Final bundle: `frontend/dist/assets/Inventory-SGRS6cx6.js`

| Phase | Errors | Warnings | Expected result |
|---|---:|---:|---|
| Normal inventory | 0 | 0 | Clean |
| Injected capability 503 | 2 | 0 | Expected failed-resource messages; mutation controls absent |
| Injected facility 503 | 2 | 0 | Expected failed-resource messages; facility blocker and retry shown |
| Routes restored | 0 | 0 | Clean; both fault banners absent and New Item restored |

Both injected failures were deterministic HTTP 503 responses with the structured `SERVICE_UNAVAILABLE` error contract. No unexpected page exception, React warning, unhandled rejection, or post-restore console message was observed.
