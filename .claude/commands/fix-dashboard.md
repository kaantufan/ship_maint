# /fix-dashboard — Phase 3.1

**Agent:** neryth_fixer
**Phase:** 3 (Dashboard & UI Overhaul)
**Estimated Time:** 3h

## Objective
Remove "System Health" section from Dashboard and replace with "Recent Actions" showing the last actions in facilities the user is responsible for.

## Context
> "Arkadaşım system health koyarsak moralleri bozulur falan dedi."
> Users don't want to see a health score that might look negative. Show productive activity instead.

## Implementation

### Backend: Recent Actions Endpoint
Add to `backend/src/routes/dashboard.ts`:

```
GET /api/v1/dashboard/recent-actions?limit=10&facilityId=optional
```

Response:
```typescript
{
  success: true,
  data: {
    actions: [
      {
        id: string;
        type: 'MAINTENANCE_COMPLETED' | 'WORK_ORDER_UPDATED' | 'INVENTORY_MOVED' | 'PART_UPDATED' | 'RUNNING_HOURS_LOGGED';
        title: string;           // "Maintenance completed on Air Filter"
        description: string;     // "Performed by John Doe"
        facilityName: string;    // "MV Ocean Star"
        partName?: string;       // "Air Filter"
        performedBy: string;     // User name
        performedAt: string;     // ISO date
        icon: string;            // Suggested icon name
      }
    ],
    total: number;
  }
}
```

Logic:
- For SYSTEM_ADMIN: show actions from all company facilities
- For PERSONNEL: show actions only from assigned facilities
- Query ActivityLog table, join with relevant entities
- Order by createdAt DESC, limit 10

### Frontend: Remove System Health

1. In `frontend/src/pages/Dashboard.tsx`:
   - Remove `HealthScoreGauge` import and usage
   - Remove system health card/section
   - Remove health score API calls

2. Remove `frontend/src/components/HealthScoreGauge.tsx` if no longer used elsewhere

### Frontend: Add LastActions Component

Create `frontend/src/components/LastActions.tsx`:

```typescript
interface LastActionsProps {
  facilityId?: string; // optional filter
}
```

Features:
1. **Timeline Layout:** Vertical timeline with action cards
2. **Action Icons:** Different Lucide icons per action type
   - Maintenance: Wrench
   - Work Order: ClipboardList
   - Inventory: Package
   - Running Hours: Clock
   - Part Update: Settings
3. **Relative Time:** "2 hours ago", "Yesterday", etc. (use date-fns `formatDistanceToNow`)
4. **Facility Tag:** Small badge showing facility name
5. **Clickable:** Navigate to the relevant record on click
6. **Empty State:** "No recent activity" with encouraging message
7. **Facility Filter:** Dropdown to filter by specific facility (for users with multiple assignments)

### Design (Neryth 3.1)
- Glass card container
- Timeline line: subtle `--n-border` color
- Action cards: surface-2 with hover lift
- Icons: `--n-accent` color
- Relative time: `--n-muted` text
- Facility badge: soft pill with `--n-accent` background at low opacity

### Dashboard Layout Update
Replace the health section with LastActions:
```
[Hero Orchestration Strip] (unchanged)
[Upcoming Maintenance | Work Orders] (unchanged, but remove cert/survey KPIs if present)
[Recent Actions] (NEW — replaces System Health)
[Calendar] (unchanged)
```

## Validation
- Build passes
- Dashboard loads without health scores
- Recent actions show correctly
- Actions filtered by user's facility assignments
- Clicking action navigates to correct record
- Works in both light/dark themes
- Mobile layout stacks properly
