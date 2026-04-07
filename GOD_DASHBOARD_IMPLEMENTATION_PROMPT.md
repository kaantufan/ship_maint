# God Dashboard — Implementation Prompt

> Copy-paste this entire prompt to Claude Code to implement the God Dashboard.

---

## ROLE & CONTEXT

You are implementing a **God Dashboard** — a separate React application for the platform owners (PLATFORM_ADMIN role) of Neryth, a multi-tenant maritime maintenance SaaS. This is NOT part of the existing tenant frontend. It's a completely separate app running on port 5174.

**CRITICAL: Read these files FIRST before writing any code:**
- `GOD_DASHBOARD_PLAN.md` — Full feature plan with page specs
- `backend/prisma/schema.prisma` — Database models (AdminUser, Company, User, GodAuditLog, ErrorTrackingLog, Feedback, etc.)
- `backend/src/routes/admin.ts` — Existing admin endpoints
- `backend/src/routes/godDashboard.ts` — Existing god endpoints
- `backend/src/routes/adminAnalytics.ts` — Existing analytics endpoints
- `backend/src/middleware/auth.ts` — Auth middleware (authenticateAdmin, requirePlatformAdmin)
- `backend/src/routes/feedback.ts` — Feedback system
- `frontend/src/` — Reference the existing frontend for patterns (Zustand stores, TanStack Query hooks, API client patterns)

---

## PHASE 1: Project Scaffold & Theme

### 1.1 Create project at `god-dashboard/` in project root

```
god-dashboard/
├── public/
│   └── favicon.svg
├── src/
│   ├── api/
│   │   └── client.ts              # Axios instance, interceptors, token management
│   ├── components/
│   │   ├── ui/                    # Base UI: Button, Card, GlassCard, Badge, Modal, SlideOver, Table, Input, Select, Tabs, Spinner, EmptyState, Tooltip
│   │   ├── charts/                # Recharts wrappers: LineChart, BarChart, AreaChart, PieChart, Heatmap, Sparkline
│   │   ├── layout/                # Sidebar, TopBar, DashboardLayout, CommandPalette
│   │   └── shared/                # KPICard, StatusBadge, HealthScore, ActivityFeed, FilterBar, SearchInput, DateRangePicker, Pagination, ConfirmDialog
│   ├── hooks/                     # useAuth, useCompanies, usePersonnel, useErrors, useAnalytics, useFeedback, useAudit
│   ├── pages/                     # Login, DashboardOverview, Companies, PersonnelTracking, Analytics, ErrorMonitor, FeedbackCenter, AuditSecurity, Notifications, Settings
│   ├── stores/                    # authStore, themeStore, notificationStore (Zustand)
│   ├── types/                     # TypeScript interfaces matching Prisma models
│   ├── utils/                     # formatters (date, number, currency), constants, healthScore calculator
│   ├── styles/
│   │   └── globals.css            # Obsidian Command theme tokens + Tailwind base
│   ├── App.tsx
│   ├── Router.tsx
│   └── main.tsx
├── index.html
├── vite.config.ts                 # port: 5174, proxy /api to backend
├── tailwind.config.ts             # Custom theme extending Obsidian Command colors
├── tsconfig.json
└── package.json
```

### 1.2 Dependencies

```bash
cd god-dashboard
npm init -y
npm install react react-dom react-router-dom @tanstack/react-query zustand axios recharts lucide-react date-fns clsx
npm install -D typescript @types/react @types/react-dom vite @vitejs/plugin-react tailwindcss postcss autoprefixer
npx tailwindcss init -p
```

### 1.3 Obsidian Command Theme

Apply this EXACT color system in `globals.css` and `tailwind.config.ts`:

```css
:root {
  --god-bg-floor:        #0B0E14;
  --god-bg-surface:      #111620;
  --god-bg-card:         #1A1F2E;
  --god-bg-elevated:     #232A3B;
  --god-bg-input:        #2A3247;

  --god-accent-primary:  #E63946;
  --god-accent-hot:      #FF6B35;
  --god-accent-gold:     #F5C842;
  --god-accent-cyan:     #00D4FF;
  --god-accent-green:    #10B981;

  --god-text-primary:    #F0F2F5;
  --god-text-secondary:  #8B95A8;
  --god-text-muted:      #4A5568;

  --god-gradient-cta:    linear-gradient(135deg, #E63946, #FF6B35);
  --god-glass-bg:        rgba(26, 31, 46, 0.7);
  --god-glass-blur:      blur(16px);
  --god-glass-border:    1px solid rgba(240, 242, 245, 0.06);

  --god-shadow-sm:       0 2px 8px rgba(0, 0, 0, 0.3);
  --god-shadow-md:       0 8px 24px rgba(0, 0, 0, 0.4);
  --god-shadow-glow:     0 0 20px rgba(230, 57, 70, 0.15);

  --god-border-subtle:   rgba(240, 242, 245, 0.06);
  --god-border-active:   rgba(230, 57, 70, 0.3);
}
```

**Design Rules (from Nautical Forge template — MUST follow):**
- NO 1px solid borders for sectioning. Use background color shifts only.
- Glassmorphism on stat cards and modals: `backdrop-filter: blur(16px)` with `--god-glass-bg`
- Tonal surface layering: floor → surface → card → elevated (deeper = darker)
- Left-border accent bars (4px) on cards to indicate status/severity
- Alternating row colors in tables, NO horizontal dividers
- Typography: Use Inter for body/data, a heavier weight for display headings
- Shadows only on active/dragged states, never static decoration

---

## PHASE 2: Backend — New Endpoints

Add these to `backend/src/routes/godDashboard.ts` (they go alongside existing god routes). All protected by `authenticateAdmin` + `requirePlatformAdmin`.

### 2.1 System Health
```typescript
// GET /api/admin/god/system-health
// Returns: memory usage (process.memoryUsage), cpu (os.cpus), uptime (process.uptime),
// DB pool stats (prisma.$metrics if available, or connection count),
// API stats (calculate from recent ErrorTrackingLog: total requests vs errors in last 24h)
```

### 2.2 User Activity Hours (Heatmap data)
```typescript
// GET /api/admin/god/users/activity-hours?companyId=&period=7d|30d
// Query ActivityLog or relevant tables grouped by:
//   - day of week (0-6)
//   - hour of day (0-23)
// Return: { heatmap: [{day, hour, count}], peakHours: {start, end}, averageDailyActive, totalActions }
```

### 2.3 Company Health Score
```typescript
// GET /api/admin/god/companies/:id/health-score
// Calculate composite score (0-100) from:
//   - Active user ratio (users who logged in last 30d / total users) × 0.25
//   - Login frequency (avg logins per user per week) × 0.20
//   - Feature adoption (distinct modules used / total modules) × 0.20
//   - Work order completion rate × 0.15
//   - Error rate inverse (fewer errors = higher score) × 0.10
//   - Feedback sentiment (resolved/total ratio) × 0.10
// Return: { score, grade: 'healthy'|'attention'|'risk', breakdown: {...}, trend, alerts }
```

### 2.4 Announcements
```typescript
// POST /api/admin/god/announcements
// Body: { title, content, priority: 'normal'|'important'|'urgent', targetCompanyIds: string[] }
// Creates a Notification record for each target company's SYSTEM_ADMIN users
// Log to GodAuditLog with action: 'SEND_ANNOUNCEMENT'
```

### 2.5 Export
```typescript
// GET /api/admin/god/export/:type?format=csv|json
// :type = companies | users | errors | feedback
// Stream response as file download with appropriate Content-Type and Content-Disposition headers
```

### 2.6 Cross-company Personnel List
```typescript
// GET /api/admin/god/personnel?page=&limit=&search=&companyId=&status=&role=
// Returns personnel across ALL companies with: user info, company name, rank, last login, action count (last 30d), status
// This is different from /god/company/:id/users which is per-company
```

**Mount all new routes** in `backend/src/routes/index.ts` under the existing god router.

---

## PHASE 3: Frontend — Core Pages

### AUTH & LAYOUT

**Login Page (`/login`):**
- Full-screen dark bg with centered glass card
- Email + password form
- Calls `POST /api/admin/auth/login`
- On success: store token in Zustand authStore, redirect to `/`
- Protected route wrapper: redirect to `/login` if no token

**Dashboard Layout:**
- Fixed left sidebar (256px, `--god-bg-surface`):
  - Top: Neryth God logo/branding
  - Nav items with Lucide icons: Dashboard, Companies, Personnel, Analytics, Errors, Feedback, Audit, Notifications, Settings
  - Active item: left accent border + slightly elevated bg
  - Bottom: User profile card (name, role badge, online status)
- Top bar (64px, `--god-bg-surface`):
  - Search input (global search across companies/users/errors)
  - Notification bell with unread count badge
  - User avatar dropdown (profile, logout)
- Main content area: scrollable, bg `--god-bg-floor`, padding 24px

---

### PAGE 1: Dashboard Overview (`/`)

**Layout: 6 KPI cards top → 2-column mid → 2-column bottom**

**KPI Cards (6, glassmorphic, 3×2 grid):**
1. Total Companies — from `GET /api/admin/analytics/overview`
2. Active Users — from same
3. Total Personnel — from same
4. Open Work Orders — from same
5. Error Rate (24h) — from `GET /api/admin/god/dashboard`
6. System Uptime — from `GET /api/admin/god/system-health`

Each card: icon (Lucide), value (large), label, trend arrow with % change, sparkline.

**Mid-Left: Platform Activity Trend (wide)**
- Recharts `<LineChart>` with 3 lines: logins, work orders created, maintenance completed
- Period selector: 7d / 30d / 90d
- Data from `GET /api/admin/analytics/overview` or custom aggregation

**Mid-Right: Company Health Matrix**
- Compact table: Company name, active users, last activity, error count, health score dot (green/yellow/red)
- Sorted by health score ascending (worst first)
- Click → navigate to `/companies` with that company selected
- Data from `GET /api/admin/tenants` + health scores

**Bottom-Left: Real-time Error Feed**
- Last 10 errors from `GET /api/admin/god/errors?limit=10`
- Each row: severity badge (colored), timestamp, message (truncated), company name
- "View All Errors →" link to `/errors`

**Bottom-Right: Recent Activity**
- Last 15 platform actions from `GET /api/admin/analytics/activity-logs?limit=15`
- Each row: icon, description, user/company, relative timestamp
- Auto-refresh every 30 seconds via React Query refetchInterval

---

### PAGE 2: Companies (`/companies`)

**Layout: 4 KPI cards top → Full-width table → SlideOver panel**

**KPI Cards:**
1. Total Companies
2. Active Companies
3. Suspended Companies
4. New This Month

**Company Table (TanStack Table):**
- Columns: Avatar/Logo, Company Name, Plan badge, User Count, Facility Count, Last Activity (relative), Status badge (active/suspended), Actions dropdown
- Search bar: filter by name, subdomain
- Filter chips: Status (all/active/suspended), Plan
- Sortable columns, pagination (10/25/50)
- Row click → open SlideOver with company details
- Actions: Shadow Mode, Edit, Suspend, View Details

**SlideOver Panel (right, 400px):**
- Company header: logo, name, status badge, plan
- Stats grid: users, facilities, work orders, errors (24h)
- Recent events list (last 5)
- Action buttons: Shadow Mode (calls impersonate endpoint with password modal), Edit Company (inline form), Suspend/Activate toggle

**Create Company Modal:**
- Triggered by "+ New Company" button
- Form: company name, subdomain, plan select, admin name, admin email, temp password
- Calls `POST /api/admin/tenants`
- On success: refresh table, show toast

**Shadow Mode Flow:**
- Click Shadow → Password confirmation modal
- Calls `POST /api/admin/tenants/:id/impersonate`
- Opens new browser tab to main frontend URL with impersonation token
- Red banner in main frontend: "SHADOW MODE — Viewing as [Company] [Exit]"

API: `GET /api/admin/tenants`, `POST /api/admin/tenants`, `PATCH /api/admin/tenants/:id`, `POST /api/admin/tenants/:id/suspend`, `POST /api/admin/tenants/:id/impersonate`

---

### PAGE 3: Personnel Tracking (`/personnel`)

**Layout: 4 KPI cards → Heatmap → Full table → SlideOver**

**KPI Cards:**
1. Total Personnel (all companies)
2. Active Today
3. Inactive This Week
4. Pending Approval

**Activity Hours Heatmap:**
- 7×24 grid (days × hours), color-coded by activity intensity
- Color scale: `--god-bg-card` (no activity) → `--god-accent-cyan` (low) → `--god-accent-gold` (medium) → `--god-accent-primary` (high)
- Filter by company dropdown
- Data from `GET /api/admin/god/users/activity-hours`
- Use Recharts custom component or a simple div-grid with dynamic bg colors

**Personnel Table:**
- Columns: Avatar, Name, Company, Rank/Role, Status (online/offline badge), Last Login (relative), Actions (30d) count, Action button
- Search, filter (company, role, status), sort, pagination
- Row click → SlideOver

**SlideOver Panel:**
- Person header: photo, name, role, company
- Performance stats: score, training completion, action count (30d)
- Activity summary: avg daily active hours, peak hours, login frequency/week
- Recent activities list
- Data from `GET /api/admin/god/company/:companyId/users` + `GET /api/admin/analytics/users/:id/details`

API: `GET /api/admin/god/personnel` (new), `GET /api/admin/god/users/activity-hours` (new), `GET /api/admin/analytics/users/:id/details`

---

### PAGE 4: Analytics (`/analytics`)

**Layout: Period selector → 4 KPI cards → 2-column charts → comparison table**

**Period Selector:** Tabs: 7d | 30d | 90d | 12m | Custom range

**KPI Cards:**
1. Monthly Active Users + trend
2. New Signups (period) + trend
3. DAU/MAU Ratio + trend
4. Avg Session Duration + trend

**Charts:**
- **User Growth (wide):** Recharts `<ComposedChart>` — bars for total users, line for active %
- **Feature Usage:** Horizontal `<BarChart>` — modules sorted by usage count
- **Work Order Analytics:** `<PieChart>` — distribution by type (emergency/routine/planned)

**Company Comparison Table:**
- Columns: Company, Users, Active %, Work Orders, Errors, Health Score
- Color-coded health score cells
- Sortable, click → navigate to company detail

API: `GET /api/admin/analytics/overview`, `GET /api/admin/analytics/users`, `GET /api/admin/analytics/works`, `GET /api/admin/god/companies/:id/health-score`

---

### PAGE 5: Error Monitor (`/errors`)

**Layout: 4 KPI cards → trend chart → full table with expandable rows**

**KPI Cards:**
1. Errors (24h) + trend vs yesterday
2. Errors (7d) + trend vs last week
3. Critical Open count
4. Most Affected Company name + count

**Error Trend Chart:** Stacked `<AreaChart>` — severity layers (critical red, high orange, medium yellow, low gray) over time

**Error Table:**
- Columns: Timestamp, Severity badge, Message (truncated), Endpoint, HTTP Status, Company, User
- Expandable rows: full stack trace (monospace, syntax highlighted), metadata JSON, request details
- Filters: severity multi-select, company dropdown, endpoint search, date range
- Auto-refresh toggle (30s interval)
- Pagination

**Company Error Distribution:** Small horizontal bar chart in sidebar or below table

API: `GET /api/admin/god/errors` (supports filtering: companyId, type, severity, startDate, endDate, page, limit)

---

### PAGE 6: Feedback Center (`/feedback`)

**Layout: 4 KPI cards → table → SlideOver**

**KPI Cards:**
1. Total Feedback
2. New/Unreviewed (urgent highlight)
3. In Progress
4. Avg Resolution Time

**Feedback Table:**
- Columns: Type badge (Bug/Feature/Improvement/Other with icons), Title, Company, Submitted By, Date, Status badge, Priority
- Filters: type, status (new/reviewed/in_progress/resolved/dismissed), company
- Row click → SlideOver

**SlideOver:**
- Header: type icon + badge, title
- Metadata: submitter, company, date, status dropdown (changeable)
- Description text (full)
- Admin Note section: textarea to add/edit notes, save button
- History timeline: status changes with timestamps and who changed
- Action buttons: Change Status, Add Note

API: `GET /api/admin/analytics/feedback`, `GET /api/feedback/:id`, `PATCH /api/feedback/:id`, `POST /api/feedback/:id/note`

---

### PAGE 7: Audit & Security (`/audit`)

**Layout: 4 KPI cards → tabbed tables (God Log | Admin Log | Sessions) → login chart**

**KPI Cards:**
1. Active Sessions count
2. Failed Logins (24h)
3. Last Shadow Mode timestamp
4. 2FA Enabled %

**Tabs:**

**Tab 1: God Audit Log**
- GodAuditLog records: IMPERSONATE, VIEW_COMPANY, VIEW_ERRORS, VIEW_USER_SESSION, etc.
- Columns: Timestamp, Admin, Action badge, Target Company, Target User, IP, Detail
- Filter: action type, date range

**Tab 2: Admin Audit Log**
- AdminAuditLog records: TENANT_CREATE, TENANT_SUSPEND, DOMAIN_VERIFY, etc.
- Same column structure

**Tab 3: Active Sessions**
- All active sessions from `GET /api/admin/god/sessions`
- Columns: User, Company, IP, Device/UA, Started, Last Activity, Actions
- "Terminate Session" button per row (with confirm dialog)
- Suspicious session highlighting: multiple IPs for same user

**Login Activity Chart:** Recharts `<BarChart>` — hourly login distribution (success vs failed stacked)

API: `GET /api/admin/god/sessions`, `GET /api/admin/analytics/activity-logs`

---

### PAGE 8: Notifications (`/notifications`)

**Layout: filter tabs → notification list → announcement modal**

**Filter Tabs:** All | Unread | System Alerts | Company Events | User Actions

**Notification List:**
- Each notification: icon, title, description, timestamp, action buttons (if applicable)
- Mark as read on click
- "Mark All Read" button
- Load more pagination

**Send Announcement Modal (triggered by "New Announcement" button):**
- Form: title, content (textarea), priority select (normal/important/urgent), target (all companies or multi-select specific ones)
- Preview before send
- Calls `POST /api/admin/god/announcements`

---

### PAGE 9: Settings (`/settings`)

**Layout: Section cards**

**Sections:**
1. **Profile:** Name, email, avatar, change password, 2FA toggle
2. **Notification Preferences:** Email alerts for: critical errors, new company, new feedback. Toggle each.
3. **Platform Config:** Default plan for new companies, maintenance mode toggle
4. **About:** Version, API status, uptime

---

## PHASE 4: Advanced Features

### 4.1 Command Palette (Cmd+K / Ctrl+K)
- Global keyboard shortcut opens a modal search
- Search across: pages, companies, users, recent errors
- Quick actions: "Shadow into [company]", "View errors for [company]", "Go to feedback"
- Use a simple fuzzy match on a combined index

### 4.2 CSV/PDF Export
- Export buttons on: Companies table, Personnel table, Error table, Feedback table
- Calls `GET /api/admin/god/export/:type?format=csv`
- Frontend triggers download via blob URL

### 4.3 Toast Notifications
- Use a simple toast system (Zustand store + portal component)
- Success (green), Error (red), Info (cyan), Warning (gold)
- Auto-dismiss after 5 seconds

---

## IMPLEMENTATION RULES

1. **TypeScript strict mode** — no `any` types, proper interfaces for all API responses
2. **TanStack Query** for ALL data fetching — proper queryKeys, staleTime, refetchInterval where needed
3. **Zustand** for auth state and UI state only — server state lives in React Query cache
4. **Error boundaries** around each page — show graceful error state, not white screen
5. **Loading skeletons** — every data section should have a skeleton loading state
6. **Empty states** — when no data (no companies, no errors, etc.), show helpful empty state with icon and message
7. **Responsive** — must work on 1280px+ screens, nice-to-have for tablet (1024px)
8. **No hardcoded colors** — use ONLY CSS custom properties (--god-*) and Tailwind theme extensions
9. **No 1px borders** — follow the Nautical Forge "No-Line" rule: use bg color shifts for sectioning
10. **Glassmorphism** on KPI cards, modals, SlideOvers: `backdrop-filter: blur(16px)` + semi-transparent bg
11. **Consistent spacing** — 8px base grid (8, 16, 24, 32, 48)
12. **Code language is English** — variables, comments, types all in English
13. **Reuse existing backend patterns** — look at how existing frontend calls APIs, follow same patterns
14. **Don't modify schema.prisma** — no migrations, work with existing models
15. **Don't modify existing routes** — only ADD new endpoints in godDashboard.ts or new route files

---

## FILE-BY-FILE IMPLEMENTATION ORDER

Execute in this exact order. After each major section, verify with `npx tsc --noEmit`.

```
STEP 1: Scaffold
  - package.json, tsconfig.json, vite.config.ts, tailwind.config.ts, index.html
  - src/main.tsx, src/App.tsx, src/Router.tsx
  - src/styles/globals.css (full theme tokens)
  - Verify: npm run dev starts without errors

STEP 2: Types
  - src/types/api.ts (Company, User, AdminUser, Error, Feedback, AuditLog, etc.)

STEP 3: API Layer
  - src/api/client.ts (Axios instance with interceptors)
  - src/stores/authStore.ts
  - src/api/auth.ts

STEP 4: Layout
  - src/components/layout/Sidebar.tsx
  - src/components/layout/TopBar.tsx
  - src/components/layout/DashboardLayout.tsx
  - src/pages/Login.tsx

STEP 5: Base UI Components
  - Button, Card, GlassCard, Badge, Modal, SlideOver, Input, Select, Tabs, Spinner, EmptyState

STEP 6: Shared Components
  - KPICard, StatusBadge, FilterBar, SearchInput, Pagination, ConfirmDialog, ActivityFeed

STEP 7: Chart Components
  - LineChart, BarChart, AreaChart, PieChart wrappers with Obsidian theme colors

STEP 8: Dashboard Overview page
  - src/hooks/useDashboard.ts
  - src/pages/DashboardOverview.tsx

STEP 9: Companies page
  - src/hooks/useCompanies.ts
  - src/pages/Companies.tsx

STEP 10: Personnel page
  - src/hooks/usePersonnel.ts
  - src/components/charts/Heatmap.tsx
  - src/pages/PersonnelTracking.tsx

STEP 11: Error Monitor page
  - src/hooks/useErrors.ts
  - src/pages/ErrorMonitor.tsx

STEP 12: Analytics page
  - src/hooks/useAnalytics.ts
  - src/pages/Analytics.tsx

STEP 13: Feedback Center page
  - src/hooks/useFeedback.ts
  - src/pages/FeedbackCenter.tsx

STEP 14: Audit & Security page
  - src/hooks/useAudit.ts
  - src/pages/AuditSecurity.tsx

STEP 15: Notifications page
  - src/pages/Notifications.tsx

STEP 16: Settings page
  - src/pages/Settings.tsx

STEP 17: Backend new endpoints
  - backend/src/routes/godDashboard.ts (add system-health, activity-hours, health-score, announcements, export, personnel)
  - Register in backend/src/routes/index.ts

STEP 18: Command Palette
  - src/components/layout/CommandPalette.tsx
  - Wire Cmd+K global handler

STEP 19: Final polish
  - Toast notification system
  - Error boundaries
  - Loading skeletons for each page
  - Verify all pages compile: npx tsc --noEmit
  - Verify backend compiles: cd backend && npx tsc --noEmit
```

---

## QUALITY CHECKLIST

Before considering done, verify:

- [ ] `cd god-dashboard && npx tsc --noEmit` passes
- [ ] `cd god-dashboard && npm run build` succeeds
- [ ] `cd backend && npx tsc --noEmit` passes (if backend modified)
- [ ] All 9 pages render without console errors
- [ ] Login flow works (token stored, protected routes redirect)
- [ ] Sidebar navigation works between all pages
- [ ] KPI cards show loading skeleton → data
- [ ] Tables have search, filter, sort, pagination
- [ ] SlideOver panels open/close properly
- [ ] Glassmorphism cards have blur effect
- [ ] No hardcoded colors — all from CSS variables
- [ ] No 1px borders — all section separation via bg color shift
- [ ] Obsidian Command dark theme throughout — no white backgrounds
