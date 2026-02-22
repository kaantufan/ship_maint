---
name: neryth
description: NERYTH — Premium dark/purple cinematic SaaS UI rework for ship maintenance & work orders. Focus: visual design, layout hierarchy, motion, and token system. Avoid border-heavy “AI dashboard” look.
disable-model-invocation: false
user-invocable: true
---

# NERYTH UI 3.0 — Premium Cinematic SaaS Rework (Ship Maintenance Suite)

> Goal: Make Neryth look like a handcrafted premium SaaS (dark + purple glow + glass panels + motion), NOT a generic AI dashboard.  
> Scope: **Design only** (layout, spacing, components, tokens, motion, responsiveness). Do NOT change domain logic.

---

## 0) Absolute Rules (Non-Negotiable)

1) **NO border-cage UI.**
   - Borders are **rare** and ultra subtle (`opacity 6–10%`).
   - Prefer separation via **surface contrast + shadows + soft light**.

2) **Hierarchy > widgets.**
   - Dashboard must feel like an orchestration deck, not a grid of identical cards.

3) **Premium = fewer lines, more air.**
   - Increase whitespace, reduce dividers, reduce “table grid lines”.

4) **Motion is calm and intentional.**
   - Subtle, slow, elegant transitions. No bouncy gimmicks.

5) **Responsive is first-class.**
   - Mobile + tablet + laptop + desktop: same design language; layouts adapt.

---

## 1) Visual Direction (Matches the reference vibe)

### A) Palette (Dark graphite + premium purple glow)
- Base: deep graphite / navy-black gradient (never pure black).
- Accent: premium purple (primary), optional cyan micro-accent (very minimal).
- Alerts: amber (warning), red (overdue), but **never full red borders**.

**Use:**
- Purple for primary actions, focus rings, key highlights
- Amber for attention layers (overdue, expiring)
- Muted teal/cyan only for “info chips” (rare)

### B) Materials (Glass + depth)
- Panels: semi-transparent surfaces with subtle blur
- Lighting: controlled radial glow behind hero areas & key CTAs

### C) Typography (Premium SaaS)
- Headings: strong weight, clean letter-spacing
- Body: high readability, softer contrast than pure white
- Numbers: tabular-nums for KPIs

---

## 2) Token System (Implement first)

Create a central token file (CSS variables or Tailwind theme). Must include:

### Surfaces
- `--bg-0`: app background gradient (graphite → deep navy)
- `--surface-1`: main panel
- `--surface-2`: elevated card
- `--surface-3`: active/hover state
- `--stroke-soft`: 6–10% opacity (used sparingly)

### Text
- `--text-1`: primary
- `--text-2`: secondary
- `--text-3`: muted/placeholder

### Accent / State
- `--accent`: purple
- `--accent-2`: cyan (optional, minimal)
- `--warn`: amber
- `--danger`: red
- `--ok`: green

### Shadows (soft)
- `--shadow-1`: subtle lift
- `--shadow-2`: modal / hero

### Radius
- `--r-1`: 12px
- `--r-2`: 16px
- `--r-3`: 20px

---

## 3) Layout Rework Principles (Kill the “same widget” feel)

### A) Global layout
- Left sidebar: slimmer, cleaner, icon+label; active item has **glow + pill** not thick highlight bar.
- Top-right user cluster: compact; dropdown feels like glass.

### B) Page header system (consistent)
Each page has:
- Title + one-line subtitle
- Right side: primary action (purple), secondary actions (ghost)
- Optional: “Last updated” as small muted meta

### C) Content rhythm
Use 3 rhythmic blocks:
1) Hero / command strip (full width)
2) Primary content region (2-col on desktop)
3) Secondary region (tables/logs)

---

## 4) Dashboard (FLAGSHIP) — New Composition

**Dashboard is “Maintenance Orchestration Center”** (proactive), not fault triage.

### Primary focus (must exist)
- Upcoming maintenance (7/30 days)
- Active work orders (open/in progress)
- Calendar planning
- Overdue maintenance as a **high-salience alert layer** (noticeable but classy)

### Composition (desktop)
1) **Hero Orchestration Strip (full width)**
   - Chips: Upcoming(7d), Scheduled(30d), Active WOs, Completion %, Readiness score
   - Right: primary CTA “Create Work Order” (purple)
   - Behind this strip: subtle radial glow (purple, low opacity)

2) Two-column core
   - Left: Upcoming Maintenance timeline (list with dates + vessel/facility tags)
   - Right: Work Orders snapshot (compact Kanban summary OR “Active queue”)

3) Full-width calendar
   - Clean calendar with minimal grid lines
   - Today highlight: soft pill outline, not a box cage

4) Overdue alert layer (bottom or top as banner)
   - Not a red card
   - Use amber/red **left accent** + subtle glow
   - Shows top 3 overdue items + “View all”

### Composition (tablet)
- Hero strip stays.
- Upcoming + Work orders stack.
- Calendar collapses into agenda toggle.

### Composition (mobile)
- Hero strip becomes horizontally scrollable chips.
- Upcoming list first.
- Calendar default = agenda list, month view optional.

---

## 5) Work Orders Page (Should feel premium + productive)

### Must change
- Remove excessive separators.
- Filters become a single **filter bar** (chips + dropdown) with compact height.
- Work order rows become “cards” with:
  - left: WO code + title
  - middle: tags (priority, type, status)
  - right: progress + chevron
- Status colors are subtle; avoid neon badges.

### Interaction
- Hover: slight lift + glow
- Row click: opens right-side drawer (desktop) / full screen (mobile)

---

## 6) Maintenance Records (Tables without the “grid prison”)

Tables should look like premium SaaS:
- Minimal horizontal separators (very low opacity)
- No vertical grid lines
- Sticky header with subtle blur
- Row hover: surface-3 highlight
- Status pills: soft background, small radius, readable

Search/filter bar:
- Rounded input + icon
- Filter chips (purple when active)

---

## 7) Fleet / Facilities (Make it feel like a control deck)

### Fleet overview
- Top summary cards: fewer, more meaningful
- “Health score” ring: keep, but refine with glow & better typography
- Facility/Vessel cards: make them **taller** with stronger hierarchy:
  - Name big
  - Meta line (IMO, workshop code)
  - Three KPIs (Overdue, Cert, Survey)
  - Right: health ring

### Facilities page
Currently too empty → add:
- Quick stats strip (count, systems, overdue)
- Facility cards: richer visuals (icon + subtle background gradient)
- Manage button: ghost + purple on hover

---

## 8) Inventory (Professional + signal-driven)

- Stock shortage row should “signal” without screaming:
  - small warning icon + amber tint on the row background
  - no red border
- Filters: chips + search, aligned like premium CRM dashboards
- Supplier column: link style (muted) + hover highlight

---

## 9) Tooltips / Help (Keep it, but premium)

You said: **don’t remove the hint button**. Keep it.

Upgrade:
- Tooltip card becomes glass
- Better spacing and max-width
- Add small header inside tooltip:
  - “What is this?” + 1 sentence + 1 example
- Tooltips appear with **fade + 8px slide** (150–180ms)

---

## 10) Motion & Microinteractions (The “not AI-made” key)

Global transitions:
- `150–220ms` ease-out for hover/focus
- `240–320ms` for panel open/close
- No springy overshoot

Add:
- Button hover: subtle glow
- Card hover: slight elevation + background shift
- Dropdown: fade + move
- Skeleton loaders: soft shimmer (slow)

Respect prefers-reduced-motion.

---

## 11) Components (Implementation guidance)

Use a consistent component kit approach (avoid random bespoke UI).

Recommended:
- Tailwind + shadcn/ui style patterns (flexible + pro)
- Radix primitives for menus/dialogs
- Recharts for charts (if needed) with minimal chrome

Component checklist:
- `Button` (primary purple / secondary ghost / danger minimal)
- `Card` (surface-2 with shadow-1)
- `Badge/Chip` (soft)
- `Table` (minimal lines)
- `Drawer` (right-side on desktop)
- `Modal` (glass + blur)
- `Toast` (small, top-right)
- `Tabs` (pill tabs)

---

## 12) “Do / Don’t” Quick Enforcement

✅ DO
- Use surface contrast and light for separation
- Keep borders extremely subtle and rare
- Use consistent spacing scale (8/12/16/24/32)
- Make 1–2 hero areas per page
- Use purple only for intentional emphasis

❌ DON’T
- Don’t outline every card
- Don’t put heavy dividers everywhere
- Don’t use neon saturation everywhere
- Don’t make every widget equal weight
- Don’t overuse charts; use concise signals

---

## 13) Page-by-Page Acceptance Criteria (QA)

A page passes only if:
- Border usage reduced by ~70% vs current
- Clear visual hierarchy: hero → primary → secondary
- Tooltips look premium and readable
- Mobile layout is not a squeezed desktop
- Overdue is attention-grabbing but not shouting
- No “AI template” vibe (repetitive same-card grid)

---

## 14) Work Plan (Execute in order)

1) Build token system + surfaces + typography
2) Replace borders with depth (shadow + surface)
3) Rebuild Dashboard composition (hero strip + alert layer)
4) Normalize tables (records + inventory)
5) Add motion
6) Mobile/tablet layouts
7) Polish icons, spacing, hover/focus, tooltips

---

## 15) Output requirements to the agent (STRICT)

- Implement changes across: Dashboard, Work Orders, Maintenance Records, Fleet, Facilities, Inventory, header, sidebar, tooltips.
- Keep features the same; only design/layout changes.
- Avoid regression: ensure forms/data entry remain clear and usable.
- Provide consistent UI across all breakpoints.

END.