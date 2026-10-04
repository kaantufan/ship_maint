# T02 screen/state inventory

## Routes

| URL | State | Truth |
|---|---|---|
| `?screen=signin` | Production sign-in presentation | Actual `MobileSignIn` labels and validation surface; preview runtime rejects locally. |
| `?screen=home` | Production assigned-work presentation | Actual `AppScaffold` and `AssignedWorkList`; no study toolbar. |
| `?screen=guided` | Production guided presentation | Actual scaffold and assigned-work surface with guided title. |
| `?study=1` | Explicit T02 study | Toolbar, disclosure, A/B/C directions, scenario controls, and web-only controls. |

## Scenarios

- **Assigned:** three assigned tasks, selection, and selected task context.
- **Checklist:** same selected work with first checklist question and 1/3 context.
- **Queued:** actual `RecordStatus` with `QUEUED`; no invented sync receipt.
- **Review:** labelled simulated review; approve is disabled and no fake approval/success is emitted.

## Evidence boundaries

The sample uses `CachedAssignedWork`-shaped fields (`title`, `assetName`, `checklistItems`, IDs, version fields). No `dueDate` or fake real receipt timestamp is used. The existing localized `workExecution.preview.disclaimer` remains the production disclaimer source where applicable; study disclosure is preview-only copy and is not a production locale edit.
