# V6 Phase 3: UI/UX Redesign — Design System + Core Pages

## Phase Objective
Implement **mobile-first redesign** inspired by UpKeep/MaintainX. Clean design system, responsive layouts, improved UX for technicians working in field.

---

## Tasks

### Task 1: Create Design System Tokens
**File:** `frontend/tailwind.config.ts`

Extend Tailwind with custom tokens:

```typescript
module.exports = {
  theme: {
    colors: {
      primary: '#2563EB',      // Blue
      secondary: '#8B5CF6',    // Purple
      success: '#10B981',      // Green
      warning: '#F59E0B',      // Amber
      danger: '#EF4444',       // Red
      neutral: { 50: '#F9FAFB', ... 950: '#030712' },
    },
    spacing: { ... },           // Standard 4px base scale
    typography: {
      heading1: 'text-3xl font-bold',
      heading2: 'text-2xl font-bold',
      body: 'text-base font-normal',
      caption: 'text-sm font-normal',
    },
    shadows: {
      sm: '0 1px 2px rgba(0,0,0,0.05)',
      md: '0 4px 6px rgba(0,0,0,0.1)',
      lg: '0 10px 15px rgba(0,0,0,0.2)',
    },
    borderRadius: { sm: '4px', md: '8px', lg: '12px' },
  },
};
```

**Verify:** Tailwind build succeeds, colors/spacing exported.

---

### Task 2: Redesign Layout Component
**File:** `frontend/src/components/Layout.tsx`

Desktop layout:
- Left sidebar (collapsible, 240px wide)
- Header with logo, facility switcher, user menu, notifications bell
- Main content area (full width minus sidebar)

Mobile layout (< 768px):
- Top header (facility name, menu icon, notifications)
- Main content area (full width)
- Bottom navigation bar (5 items: Dashboard, Work Orders, Team, Assets, Menu)

Features:
- Sidebar icons + labels (collapsible to icons-only on smaller screens)
- Active route indicator
- Dark mode toggle (optional, store in localStorage)
- Responsive breakpoints: mobile (320px), tablet (768px), desktop (1024px+)

**Verify:** Layouts render correctly on 320px, 768px, 1024px, 1920px viewports.

---

### Task 3: Redesign Dashboard Page
**File:** `frontend/src/pages/Dashboard.tsx`

Card-based layout:
- Welcome card: "Merhaba [Name], bugün ne yapacağız?" with quick actions
- Status overview: 4 cards showing (Active WOs, Completed Today, Pending Approvals, Overdue)
- Color coding: Green (complete), Blue (active), Amber (warning), Red (urgent)
- Quick action buttons: "Yeni İş Emri", "Takımı Gör", "Cihaz Bul"
- Upcoming maintenance: horizontal scroll of next 5 scheduled tasks
- Team activity: last 3 actions (logged by other team members)
- All data scoped to current facility

**Verify:** Cards display with correct data, color coding consistent.

---

### Task 4: Create Personal Assistant Greeting Screen
**File:** `frontend/src/components/PersonalAssistant.tsx`, `frontend/src/pages/AssistantGreeting.tsx`

Screen shown after login (before dashboard):
- Large greeting: "Merhaba [Name], bugün nasılsın?"
- 4 option cards (clickable):
  1. "Atanan işlerimi incele" → Go to Work Orders (filtered to assigned)
  2. "Hangi çalışma arkadaşım aktif" → Go to Team page
  3. "Gelen kutum" → Go to Notifications/Messages
  4. "Bildirimlerim" → Go to Alerts page
- "Panelden devam et" button at bottom → Go to Dashboard
- Toggle: "Bunu bir daha gösterme" (store in localStorage: `skipAssistantGreeting`)

Display logic:
- Show on first login of session (if not skipped)
- User can re-enable in settings

**Verify:** Greeting renders, navigation works, localStorage toggle works.

---

### Task 5: Redesign Work Orders Page
**File:** `frontend/src/pages/WorkOrders.tsx`

Card-based list:
- Filter bar: status, priority, facility, assigned to (mobile: collapsible)
- Each WO card shows:
  - Left border colored by status (Blue: Open, Green: In Progress, Gray: Closed)
  - Priority badge (small circle: Red/Amber/Green)
  - Title (truncated, 40 chars)
  - Equipment/Location
  - Assigned technician
  - Due date (if SLA enabled)
  - Swipe actions (mobile): Mark complete, Re-assign, View details
- Click card → opens detail modal or page
- "Create WO" button (sticky, bottom-right on mobile)

**Verify:** Cards render with borders/badges, filters work, swipe works on touch.

---

### Task 6: Redesign Sidebar Component
**File:** `frontend/src/components/Sidebar.tsx`

Features:
- Clean icons (using lucide-react or feather icons)
- Groups: Dashboard, Work Orders, Assets, Team, Settings
- Active route highlighted (background color or left accent bar)
- Icons + labels on desktop, icons only on tablet/mobile
- Collapse button (desktop) → toggles icon-only mode
- Smooth transitions on collapse/expand
- Mobile: collapses off-screen by default

**Verify:** Navigation works, active state shows correctly, collapse animation smooth.

---

### Task 7: Redesign Bottom Navigation
**File:** `frontend/src/components/BottomNav.tsx` (mobile only)

5 main navigation items:
1. Dashboard (house icon)
2. Work Orders (checkmark icon)
3. Team (users icon)
4. Assets (tool icon)
5. More (menu icon → opens additional pages)

Features:
- Sticky to bottom of viewport
- Icons + labels (fit in 5 items, labels truncated if needed)
- Active item highlighted (color or underline)
- 48px minimum touch target per item
- Facility-aware (only shows modules enabled for current facility)

**Verify:** Bottom nav visible on mobile, taps work, all items accessible.

---

### Task 8: Update Responsive Breakpoints
**File:** `frontend/tailwind.config.ts` (add breakpoints)

Tailwind breakpoints (use existing defaults):
- `sm: 640px` — Small phones (landscape)
- `md: 768px` — Tablets
- `lg: 1024px` — Desktops
- `xl: 1280px` — Large desktops

Component media queries:
- Mobile: `< 640px` (default style)
- Tablet: `md:` prefix
- Desktop: `lg:` prefix

Test viewports:
- 320px (small phone portrait)
- 768px (tablet portrait)
- 1024px (desktop)
- 1920px (large desktop)

**Verify:** Test on actual devices or DevTools, no overflow on any viewport.

---

### Task 9: Update Form Components
**File:** `frontend/src/components/FormInput.tsx` and related

Changes:
- Input height: 44px (min, for touch)
- Font size: 16px (prevents iOS zoom on focus)
- Padding: 12px horizontal, 8px vertical
- Border: 1px solid (neutral-200)
- Focus: blue outline, 2px
- Error state: red border + red helper text below
- Label: 14px, bold, gray-700
- Placeholder: 14px, gray-400

Example:
```tsx
<FormInput
  label="Work Order Title"
  placeholder="e.g., Engine check"
  value={title}
  onChange={setTitle}
  error={errors.title}
  required
/>
```

**Verify:** Form inputs are mobile-friendly, errors display correctly.

---

### Task 10: Update Core Components for New Design
**Files:** `frontend/src/components/StatusBadge.tsx`, `DataTable.tsx`, `Modal.tsx`

**StatusBadge:**
- Colors: Blue (open), Green (completed), Amber (pending), Red (overdue)
- Rounded pills (border-radius: 12px)
- 8px padding, 12px font-size

**DataTable:**
- Card layout on mobile (rows → stacked cards)
- Grid layout on desktop (standard table, but with better spacing)
- Sticky header (desktop)
- Swipe-to-reveal actions (mobile)

**Modal:**
- Full-screen on mobile (< 640px)
- 400-600px wide on desktop (centered)
- Dismiss button (X) in top-right
- Smooth slide-up animation (mobile), fade-in (desktop)

**Verify:** All components render correctly at different breakpoints.

---

## Verification Steps

1. **Design System:** Tailwind colors, spacing, typography render correctly ✓
2. **Layout Responsive:** Test 320px, 768px, 1024px viewports ✓
3. **Sidebar/Nav:** Navigation works, active states correct ✓
4. **Dashboard:** Stats display, quick actions clickable ✓
5. **Greeting Screen:** Shows after login, localStorage toggle works ✓
6. **Work Orders:** Cards display with borders/badges, filters work ✓
7. **Forms:** Inputs 44px tall, error states visible ✓
8. **Modals:** Full-screen on mobile, centered on desktop ✓
9. **Touch Targets:** All buttons/links >= 48px (mobile) ✓
10. **Performance:** No layout shift, animations smooth on 60Hz ✓

---

## Critical Notes

- **Mobile-first:** Design for 320px first, then enhance for larger screens
- **Touch-friendly:** All interactive elements >= 44-48px
- **Accessibility:** Color contrast >= 4.5:1, semantic HTML
- **Performance:** Lazy-load images, memoize components to avoid re-renders

---

## Gate
After completion, run `/quality-gate` before proceeding to Phase 4.
