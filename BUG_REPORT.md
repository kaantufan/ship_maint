# Neryth Platform — Bug Report & Fix Summary

**Date:** April 7, 2026
**Scope:** End-to-end testing with real data — both tenant frontend (port 5173) and god-dashboard (port 5174)

---

## Critical Bugs Found & Fixed

### 1. Stuck Page Animation — All Pages Invisible (CRITICAL)

**Symptom:** Every page in the tenant frontend appeared nearly invisible — text at ~26% opacity, content barely readable against the light background.

**Root Cause:** `AnimatedPage` wrapper in `App.tsx` used Framer Motion `motion.div` with `initial={{ opacity: 0, y: 10 }}` and `animate={{ opacity: 1, y: 0 }}`, but the animation was getting stuck mid-transition. Without a parent `AnimatePresence` to orchestrate lifecycle, and combined with React Router re-renders, the entrance animation never completed — leaving the wrapper permanently at partial opacity.

Additionally, `Layout.tsx` had an `<AnimatePresence mode="wait">` wrapping `<Outlet />` with a bare `motion.div` (no animation props), creating a secondary stuck animation layer.

**Files Changed:**
- `frontend/src/App.tsx` — Replaced `AnimatedPage` with a passthrough `<>{children}</>` (removed `motion.div` wrapper)
- `frontend/src/components/Layout.tsx` — Replaced `<AnimatePresence mode="wait"><motion.div><Outlet /></motion.div></AnimatePresence>` with plain `<Outlet />`

**Impact:** All tenant frontend pages now render at full opacity immediately.

---

### 2. Error Object Crash — "Objects are not valid as React child" (CRITICAL)

**Symptom:** Intermittent React crash when backend returns `{ success: false, error: { code, message } }` in a 2xx response (race condition during token refresh). Components try to render the error object as a string, causing crash.

**Root Cause:** Backend `normalizeErrorResponse` middleware transforms all error strings to `{ code, message }` objects. When the axios success interceptor passes these 2xx error responses through, React Query delivers them to components which crash trying to render the object.

**Files Changed:**
- `frontend/src/services/client.ts` — Added success response interceptor that rejects `{ success: false }` responses, extracting the error message string
- `god-dashboard/src/api/client.ts` — Same fix applied to god-dashboard's axios client

**Impact:** Error responses are now properly caught by React Query's error handling instead of being passed to components.

---

### 3. Light Mode Contrast — Washed Out Cards & Text (MEDIUM)

**Symptom:** In light mode, cards were nearly invisible (white on white) with minimal border/shadow definition. Muted text color was too light for accessible reading.

**Root Cause:** Light mode CSS tokens were too subtle:
- `--n-stroke-soft: rgba(0, 0, 0, 0.06)` — barely 6% opacity border
- `--n-shadow-panel` — only 6% and 4% opacity shadows
- `--n-muted` color too light for WCAG AA compliance
- `.card` background at 92% opacity creating transparent white-on-white cards

**Files Changed:**
- `frontend/src/index.css`:
  - `--n-muted`: `98 109 136` → `75 85 110` (darker for better contrast)
  - `--n-stroke-soft`: `rgba(0, 0, 0, 0.06)` → `rgba(0, 0, 0, 0.10)`
  - `--n-shadow-panel`: opacity bumped from 6%/4% to 10%/6%
  - `.card` background: `rgb(var(--n-panel) / 0.92)` → `rgb(var(--n-panel))` (fully opaque)

**Impact:** Cards now have visible borders and shadows, text has better contrast, and the overall light mode appearance is clean and professional.

---

## Bugs Found in Previous Session (Already Fixed)

### 4. Analytics 500 Errors — SQL Column Names

Backend raw SQL queries used snake_case column names (`created_at`) while Prisma schema uses camelCase (`createdAt`) without `@map`. Fixed by adding double-quoted camelCase identifiers in raw SQL.

**File:** `backend/src/services/analyticsService.ts`

### 5. System Health 404 — Missing Endpoint

God-dashboard called `/admin/god/system-health` which didn't exist.

**File:** `backend/src/routes/godDashboard.ts` — Added endpoint

### 6. Facilities Page — Mock Data

God-dashboard Facilities page used hardcoded mock data instead of real API.

**Files:** Created `god-dashboard/src/hooks/useFacilities.ts`, rewrote `god-dashboard/src/pages/Facilities.tsx`

### 7. SQL Injection Risk — Company Users Analytics

`getCompanyUsersAnalytics` used string interpolation for company ID in raw SQL.

**File:** `backend/src/services/analyticsService.ts` — Replaced with Prisma `groupBy`

---

## Pages Tested & Verified Working

### Tenant Frontend (localhost:5173)
| Page | Status | Notes |
|------|--------|-------|
| Dashboard (/) | OK | Real data: stats, calendar, activities, critical alerts |
| Work Orders | OK | 10 Draft, 13 Open, 1 In Progress, 5 Overdue |
| Maintenance | OK | Empty state with "İlk Bakım Kaydını Ekle" button |
| Fleet | OK | 2 facilities, 6 overdue maintenance |
| Facilities | OK | Real facility data |
| Inventory | OK | Loads correctly |
| Suppliers | OK | Loads correctly |
| Personnel | OK | Loads correctly |
| Settings | OK | Tabs: Tesis Türleri, Rütbeler, Bakım Türleri, etc. |

### God Dashboard (localhost:5174)
| Page | Status | Notes |
|------|--------|-------|
| Dashboard | OK | 8 Companies, 24 Facilities, 186 Personnel, 24 Open WOs |
| Companies | OK | 6 active tenants, 1 suspended, full table with plans |
| Facilities | OK | Real data (Istanbul Workshop, MV Marmara Star) |
| Personnel | OK | 4 total, activity heatmap working |
| Analytics | OK | Charts: Monthly Tasks, Maintenance Logic, Fleet Trend |
| Categories | OK | 42 taxonomy items, archetype distribution |
| Settings | OK | Profile, security, sessions, regional config |

---

## Remaining Notes

1. **FleetDashboard.tsx** uses inline Framer Motion animations on individual cards (`initial={{ opacity: 0, y: 16 }}`). These work correctly as standalone animations but may occasionally appear slightly delayed. Not a bug — just a design consideration.

2. **Backend restart required** for previous session's fixes (analytics SQL, system-health endpoint, facilities endpoint) to take effect. Vite only hot-reloads frontend changes.

3. **Turkish i18n** is active and working — Dashboard shows "Filo Genel Görünümü", "İş Emirleri", "Bakım Kayıtları" etc.

4. **Dark mode** was not affected by any of these fixes — all changes are light-mode specific or universal improvements.
