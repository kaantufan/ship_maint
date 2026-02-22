---
name: neryth
description: Neryth UI Patch v3.1 — Navy cinematic cleanup: contrast fixes, surface separation via texture (not borders), solid popovers, redesigned notification panel, calendar visibility, animated wave sidebar, typography/icon ratios. Design-only changes.
disable-model-invocation: false
user-invocable: true
---

# NERYTH UI PATCH v3.1 — Navy Cinematic Cleanup (Design Only)

> **Context:** Apply targeted UI fixes based on current screenshots.  
> **Goal:** Remove “template” feel, improve readability/contrast, restore a **navy (lacivert) cinematic** identity (purple is reduced/removed), improve separation using **surface/texture** instead of harsh white borders, and add a subtle **wave motion** in the sidebar when expanded.  
> **Scope:** Design + layout + tokens + motion only. Do NOT change business logic or feature set.

---

## 0) Hard Rules

- **No white border cages.** Replace borders with **surface contrast + texture + shadow**.
- **No translucent overlays that allow background text to show through** for popovers/drawers/menus.
- **Navy-first palette.** Purple accents must be removed or reduced to near-zero (only if absolutely necessary).
- All text must meet **legibility**: do not allow light text over light backgrounds; ensure sufficient contrast.

---

## 1) Palette Adjustment — From Purple to Navy

### Primary identity
- Background must be **navy** with slight tonal variation (not flat black).
- Accent should shift from purple to **muted teal/cyan** or **steel-blue**.

### Recommended tokens (adjust to your codebase)
- `--bg-0`: #07131F
- `--bg-1`: #0A1A2A
- `--bg-2`: #0D2033

Surfaces:
- `--surface-1`: #0F2437
- `--surface-2`: #132A40
- `--surface-3`: #18314B

Strokes (rare):
- `--stroke-soft`: rgba(230, 238, 245, 0.06)  (6%)
- `--stroke-mid`:  rgba(230, 238, 245, 0.10)  (10%)

Text:
- `--text-1`: #E6EEF5
- `--text-2`: #B9C7D6
- `--muted`:  #7F93A6

Accents:
- `--accent`:   #2C6E91  (steel-blue)
- `--accent-2`: #2F7D6D  (muted teal)
- `--warn`:     #C38A2C  (amber)
- `--danger`:   #9E3D3D

> Remove purple fills from calendar selection and major highlights. If needed, use `--accent` or `--accent-2`.

---

## 2) Fix List (Mapped to Your Screenshot Notes)

### (1) White background + white text conflict (month list dropdown)
**Problem:** Dropdown list has white background with light text → unreadable.  
**Fix:**
- Dropdown menu background must be `--surface-2` (navy surface).
- Text must be `--text-1` and hover state `--surface-3`.
- Selected item: subtle accent pill background (no bright blue blocks).

**Acceptance:**
- Month list is readable at a glance.
- No pure white backgrounds in dark mode menus.

---

### (2) Replace “white outline” on the month/year control with texture/surface difference
**Problem:** White stroke makes it look harsh and cheap.  
**Fix:**
- Remove bright outline.
- Use:
  - slightly lighter surface (surface-3) for the control background
  - soft shadow and subtle inner highlight
  - optional micro-grain texture overlay
- Focus ring uses accent (steel-blue) at low opacity, not white.

**Acceptance:**
- Control is clearly interactive without a white border.

---

### (3) Popover/tooltip transparency causes background text bleed
**Problem:** Popover is semi-transparent; background text competes.  
**Fix:**
- Popovers must be **opaque** (or near-opaque).
- Use `--surface-2` with **opacity 0.98** maximum.
- Add blur to the popover background if you want glass feel, but keep opacity high enough that background text is not readable.
- Add shadow-2 and soft stroke.

**Acceptance:**
- No background text visible through popovers.

---

### (4) Notification panel looks like generic template (needs redesign)
**Problem:** Notification drawer/panel is “default template” with hard borders and plain list.  
**Fix (Visual redesign):**
- Panel header: stronger hierarchy (title left, actions right).
- Tabs become **pill tabs** (soft fill) instead of underlined text.
- Notification rows become “engineered list items”:
  - left: icon + severity dot
  - center: title (bold) + subtitle (muted)
  - right: timestamp + compact action icons
- Use **surface contrast** between rows on hover, not borders.
- Severity: use subtle left accent bar or dot (amber/red) but keep backgrounds restrained.

**Acceptance:**
- Panel reads like premium product, not default UI kit.
- Borders reduced; surfaces and spacing do the work.

---

### (5) Calendar “events/marks” invisible because same color as background
**Problem:** Days with content are not distinguishable.  
**Fix:**
- Add a minimal “day marker system”:
  - small dot(s) under day number for upcoming/overdue
  - or a faint background tint for days with items
- Use `--accent-2` (upcoming) and `--warn`/`--danger` (overdue) at low intensity.
- Today: subtle ring (accent) + slightly elevated surface.
- Selected day: surface-3 + accent underline (not purple fill).

**Acceptance:**
- Days with maintenance are visible immediately.
- Overdue days are noticeable but not screaming.

---

### (6) KPI strip separation + typography/icon ratio tuning
**Problem:** Top strip needs clearer separation; icons/text sizes feel off. Numbers are OK.  
**Fix:**
- Increase separation using:
  - slightly elevated surface background behind the strip (`--surface-1`)
  - subtle top highlight gradient
  - remove harsh outlines, keep 6–8% stroke only if needed
- Typography ratios:
  - KPI label: 12–13px, `--muted`
  - KPI value: 28–34px, bold, tabular numerals
  - KPI helper text: 12px
- Icon sizes:
  - KPI icon: 14–16px and muted
  - Avoid oversized icons competing with numbers

**Acceptance:**
- Strip reads as a premium “command band”.
- Numbers remain dominant, icons/support text subordinate.

---

## 3) Global Background Refinement (Navy tonal shift)
**Requirement:** Background should be lacivert with gentle tonal variation; purple was bad.  
**Fix:**
- Use a 2–3 stop navy gradient (bg-0 → bg-2).
- Add ultra-subtle grain (opacity 0.03–0.05).
- Reduce any purple glow layers to 0. If glow is needed, use steel-blue at very low opacity.

**Acceptance:**
- Background feels cinematic and maritime, not purple SaaS.

---

## 4) Sidebar Animation — Continuous Wave When Expanded
**Requirement:** Menu bar açıkken sürekli ilerleyen dalga teması (subtle).  
**Implementation direction (design):**
- Add a low-opacity animated wave texture inside the sidebar background.
- Must be subtle:
  - opacity 0.04–0.07
  - slow horizontal movement (20–40s loop)
  - pauses/disabled with `prefers-reduced-motion`
- When sidebar collapsed: wave hidden or reduced to near-zero.

**Acceptance:**
- Animation feels premium and maritime, not distracting.
- No performance issues; respects reduced motion.

---

## 5) Component Style Rules (Apply Everywhere)
- Drop heavy borders. Use:
  - surface contrast
  - soft shadow
  - subtle inner highlights
- Reduce separators:
  - Tables: no vertical lines, minimal horizontal lines at 6–8% opacity.
- Buttons:
  - primary uses `--accent`
  - avoid purple primary
- Chips/pills:
  - soft background fills, no bright outlines

---

## 6) Smart Help (Tooltip) — Keep It, Make It Premium & Opaque
- Keep the “info (i)” hint.
- Tooltip/popover must be opaque (`--surface-2` @ 0.98).
- Technical copy stays short and operational.
- Motion: 160–200ms fade + translateY(6px).

---

## 7) Delivery Instructions to the Agent (Do This Now)
Apply changes in this order:

1) **Theme tokens**: switch palette to navy, remove purple dominance.
2) **Dropdown menus**: fix white backgrounds; ensure readable contrast.
3) **Controls**: replace white outlines with surface/texture separation.
4) **Popovers/tooltips**: enforce near-opaque surfaces to prevent bleed.
5) **Notifications redesign**: header/tabs/rows, remove template look.
6) **Calendar markers**: visible day indicators for upcoming/overdue.
7) **KPI strip**: better separation + typography/icon ratio alignment.
8) **Sidebar wave animation**: subtle continuous wave when expanded + reduced motion support.

---

## 8) Acceptance Checklist (Must Pass)
- No white-on-white in any dropdown/menu.
- No popover showing background text through it.
- Borders reduced by at least ~60% vs current.
- Calendar days with events are visible without guessing.
- Sidebar wave animation is subtle and non-distracting.
- Navy tone identity restored; purple no longer defines the UI.
- KPI strip: numbers dominant, labels/icons properly subordinate.---
name: neryth
description: Neryth UI Patch v3.1 — Navy cinematic cleanup: contrast fixes, surface separation via texture (not borders), solid popovers, redesigned notification panel, calendar visibility, animated wave sidebar, typography/icon ratios. Design-only changes.
disable-model-invocation: false
user-invocable: true
---

# NERYTH UI PATCH v3.1 — Navy Cinematic Cleanup (Design Only)

> **Context:** Apply targeted UI fixes based on current screenshots.  
> **Goal:** Remove “template” feel, improve readability/contrast, restore a **navy (lacivert) cinematic** identity (purple is reduced/removed), improve separation using **surface/texture** instead of harsh white borders, and add a subtle **wave motion** in the sidebar when expanded.  
> **Scope:** Design + layout + tokens + motion only. Do NOT change business logic or feature set.

---

## 0) Hard Rules

- **No white border cages.** Replace borders with **surface contrast + texture + shadow**.
- **No translucent overlays that allow background text to show through** for popovers/drawers/menus.
- **Navy-first palette.** Purple accents must be removed or reduced to near-zero (only if absolutely necessary).
- All text must meet **legibility**: do not allow light text over light backgrounds; ensure sufficient contrast.

---

## 1) Palette Adjustment — From Purple to Navy

### Primary identity
- Background must be **navy** with slight tonal variation (not flat black).
- Accent should shift from purple to **muted teal/cyan** or **steel-blue**.

### Recommended tokens (adjust to your codebase)
- `--bg-0`: #07131F
- `--bg-1`: #0A1A2A
- `--bg-2`: #0D2033

Surfaces:
- `--surface-1`: #0F2437
- `--surface-2`: #132A40
- `--surface-3`: #18314B

Strokes (rare):
- `--stroke-soft`: rgba(230, 238, 245, 0.06)  (6%)
- `--stroke-mid`:  rgba(230, 238, 245, 0.10)  (10%)

Text:
- `--text-1`: #E6EEF5
- `--text-2`: #B9C7D6
- `--muted`:  #7F93A6

Accents:
- `--accent`:   #2C6E91  (steel-blue)
- `--accent-2`: #2F7D6D  (muted teal)
- `--warn`:     #C38A2C  (amber)
- `--danger`:   #9E3D3D

> Remove purple fills from calendar selection and major highlights. If needed, use `--accent` or `--accent-2`.

---

## 2) Fix List (Mapped to Your Screenshot Notes)

### (1) White background + white text conflict (month list dropdown)
**Problem:** Dropdown list has white background with light text → unreadable.  
**Fix:**
- Dropdown menu background must be `--surface-2` (navy surface).
- Text must be `--text-1` and hover state `--surface-3`.
- Selected item: subtle accent pill background (no bright blue blocks).

**Acceptance:**
- Month list is readable at a glance.
- No pure white backgrounds in dark mode menus.

---

### (2) Replace “white outline” on the month/year control with texture/surface difference
**Problem:** White stroke makes it look harsh and cheap.  
**Fix:**
- Remove bright outline.
- Use:
  - slightly lighter surface (surface-3) for the control background
  - soft shadow and subtle inner highlight
  - optional micro-grain texture overlay
- Focus ring uses accent (steel-blue) at low opacity, not white.

**Acceptance:**
- Control is clearly interactive without a white border.

---

### (3) Popover/tooltip transparency causes background text bleed
**Problem:** Popover is semi-transparent; background text competes.  
**Fix:**
- Popovers must be **opaque** (or near-opaque).
- Use `--surface-2` with **opacity 0.98** maximum.
- Add blur to the popover background if you want glass feel, but keep opacity high enough that background text is not readable.
- Add shadow-2 and soft stroke.

**Acceptance:**
- No background text visible through popovers.

---

### (4) Notification panel looks like generic template (needs redesign)
**Problem:** Notification drawer/panel is “default template” with hard borders and plain list.  
**Fix (Visual redesign):**
- Panel header: stronger hierarchy (title left, actions right).
- Tabs become **pill tabs** (soft fill) instead of underlined text.
- Notification rows become “engineered list items”:
  - left: icon + severity dot
  - center: title (bold) + subtitle (muted)
  - right: timestamp + compact action icons
- Use **surface contrast** between rows on hover, not borders.
- Severity: use subtle left accent bar or dot (amber/red) but keep backgrounds restrained.

**Acceptance:**
- Panel reads like premium product, not default UI kit.
- Borders reduced; surfaces and spacing do the work.

---

### (5) Calendar “events/marks” invisible because same color as background
**Problem:** Days with content are not distinguishable.  
**Fix:**
- Add a minimal “day marker system”:
  - small dot(s) under day number for upcoming/overdue
  - or a faint background tint for days with items
- Use `--accent-2` (upcoming) and `--warn`/`--danger` (overdue) at low intensity.
- Today: subtle ring (accent) + slightly elevated surface.
- Selected day: surface-3 + accent underline (not purple fill).

**Acceptance:**
- Days with maintenance are visible immediately.
- Overdue days are noticeable but not screaming.

---

### (6) KPI strip separation + typography/icon ratio tuning
**Problem:** Top strip needs clearer separation; icons/text sizes feel off. Numbers are OK.  
**Fix:**
- Increase separation using:
  - slightly elevated surface background behind the strip (`--surface-1`)
  - subtle top highlight gradient
  - remove harsh outlines, keep 6–8% stroke only if needed
- Typography ratios:
  - KPI label: 12–13px, `--muted`
  - KPI value: 28–34px, bold, tabular numerals
  - KPI helper text: 12px
- Icon sizes:
  - KPI icon: 14–16px and muted
  - Avoid oversized icons competing with numbers

**Acceptance:**
- Strip reads as a premium “command band”.
- Numbers remain dominant, icons/support text subordinate.

---

## 3) Global Background Refinement (Navy tonal shift)
**Requirement:** Background should be lacivert with gentle tonal variation; purple was bad.  
**Fix:**
- Use a 2–3 stop navy gradient (bg-0 → bg-2).
- Add ultra-subtle grain (opacity 0.03–0.05).
- Reduce any purple glow layers to 0. If glow is needed, use steel-blue at very low opacity.

**Acceptance:**
- Background feels cinematic and maritime, not purple SaaS.

---

## 4) Sidebar Animation — Continuous Wave When Expanded
**Requirement:** Menu bar açıkken sürekli ilerleyen dalga teması (subtle).  
**Implementation direction (design):**
- Add a low-opacity animated wave texture inside the sidebar background.
- Must be subtle:
  - opacity 0.04–0.07
  - slow horizontal movement (20–40s loop)
  - pauses/disabled with `prefers-reduced-motion`
- When sidebar collapsed: wave hidden or reduced to near-zero.

**Acceptance:**
- Animation feels premium and maritime, not distracting.
- No performance issues; respects reduced motion.

---

## 5) Component Style Rules (Apply Everywhere)
- Drop heavy borders. Use:
  - surface contrast
  - soft shadow
  - subtle inner highlights
- Reduce separators:
  - Tables: no vertical lines, minimal horizontal lines at 6–8% opacity.
- Buttons:
  - primary uses `--accent`
  - avoid purple primary
- Chips/pills:
  - soft background fills, no bright outlines

---

## 6) Smart Help (Tooltip) — Keep It, Make It Premium & Opaque
- Keep the “info (i)” hint.
- Tooltip/popover must be opaque (`--surface-2` @ 0.98).
- Technical copy stays short and operational.
- Motion: 160–200ms fade + translateY(6px).

---

## 7) Delivery Instructions to the Agent (Do This Now)
Apply changes in this order:

1) **Theme tokens**: switch palette to navy, remove purple dominance.
2) **Dropdown menus**: fix white backgrounds; ensure readable contrast.
3) **Controls**: replace white outlines with surface/texture separation.
4) **Popovers/tooltips**: enforce near-opaque surfaces to prevent bleed.
5) **Notifications redesign**: header/tabs/rows, remove template look.
6) **Calendar markers**: visible day indicators for upcoming/overdue.
7) **KPI strip**: better separation + typography/icon ratio alignment.
8) **Sidebar wave animation**: subtle continuous wave when expanded + reduced motion support.

---

## 8) Acceptance Checklist (Must Pass)
- No white-on-white in any dropdown/menu.
- No popover showing background text through it.
- Borders reduced by at least ~60% vs current.
- Calendar days with events are visible without guessing.
- Sidebar wave animation is subtle and non-distracting.
- Navy tone identity restored; purple no longer defines the UI.
- KPI strip: numbers dominant, labels/icons properly subordinate.