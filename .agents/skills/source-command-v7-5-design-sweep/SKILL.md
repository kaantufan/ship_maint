---
name: "source-command-v7-5-design-sweep"
description: "Neryth v7.5 — Nordic Light (P6) A+C hybrid design sweep. The token contract + find/fix rules to bring any page/component in line with NERYTH_NORDIC_PILOT.html."
---

# source-command-v7-5-design-sweep

Use this skill when the user asks to run the migrated source command `v7.5-design-sweep`.

## Command Template

# /v7.5-design-sweep — Nordic Light (A+C hybrid) Design Contract

Source of truth: `NERYTH_NORDIC_PILOT.html` (`:root` block = the token contract, already
migrated into `frontend/src/index.css`). This command is the spec every implementer + the
`fixer-control` gate use when applying the Nordic design.

**Golden principle:** never hardcode colors, glow, or hover-lift inline. Use the design
tokens / utility classes so **light mode renders flat Nordic (pilot)** and **dark mode keeps
its existing depth** automatically. One edit, both themes correct.

## Design language

**A (Industrial Sharp) — chrome & structure**
- Cards/panels → `.card` or `rounded-[var(--n-radius-card)]` (8px), `1px solid rgb(var(--n-border))`,
  `box-shadow: var(--n-shadow-panel)` (none in light). **No** hover translate-lift, **no** glow.
  Interactive hover = `var(--n-shadow-panel-hover)` only.
- Buttons → `.btn` / `.btn-primary` / `.btn-secondary` / `.btn-ghost`. 6px radius, no glow,
  active press (`translateY(1px)`), 120ms transitions.
- Tables → `.table-card` wrapper (8px). `thead th`: mono, uppercase, 9.5–11px, on `--n-bg-0`.
  Row hover = `rgb(var(--n-accent) / 0.09)` (accent-soft), **not** panel-alt.
- KPI / StatCard → flat `.card`, mono uppercase label, tabular-nums value. No hover-lift, no glow.
- Sidebar nav → flat items; active = `--n-accent-soft` bg + **2px left border** in `--n-accent`,
  text `--n-text`, icon `--n-accent`. Section labels mono, uppercase, `0.14em`, `--n-muted`.
  **No** framer-motion pill, **no** glow shadow.

**C (Soft Depth) — forms & inputs**
- Inputs/selects/search → `.input` / `.select` (11px radius), `box-shadow: var(--n-inset)`,
  transparent border. Focus = `var(--n-inset), 0 0 0 3px rgb(var(--n-accent)/0.13)` + 0.5α border.

## Color tokens (Tailwind ↔ CSS var)
`n-bg` `--n-bg-0` · `n-bg-deep` `--n-bg-1` · `n-panel` `--n-panel` · `n-panel-alt` `--n-panel-alt` ·
`n-border` `--n-border` · `n-text` `--n-text-0` · `n-text-sub` `--n-text-1` · `n-muted` `--n-muted` ·
`n-accent` / `n-accent-light` · `n-warn` · `n-crit` · `n-ok`.
Status → accent(open) · warn(pending/due) · ok(done/approved) · crit(overdue/critical) · muted(draft/cancelled).

## Find → fix (sweep rules)
1. `rounded-xl` / `rounded-2xl` on a **card/panel/tile** → `rounded-[var(--n-radius-card)]` (or use `.card`).
   (Leave pills, avatars, icon-chips, modals — modals stay 16px via `.card-elevated`.)
2. Hardcoded accent hex → token. Replace any of
   `#06B6D4` `#0891B2` `rgb(6 182 212)` `rgba(6,182,212,*)` `#22D3EE` (as a *light* accent) `#3B82F6` `#5BADF7`
   used as **brand/accent** → `rgb(var(--n-accent))` / `text-n-accent` / `bg-n-accent`.
3. Inline glow on cards/tiles → remove. Any `box-shadow: 0 0 Npx rgba(... )` "glow" on a panel,
   KPI, table, nav, or pagination button → delete (let `var(--n-shadow-panel*)` govern).
4. Card hover-lift → remove. `transform: translateY(-2px)` / `hover:-translate-y-*` on cards → delete.
5. Accent **gradients** as fills (`linear-gradient(... cyan/teal ...)` on buttons, active pills,
   pagination) → flat `rgb(var(--n-accent))`.
6. Raw status/priority hex → semantic tokens (see Color tokens). Prefer `<StatusBadge>` / `.badge-*`.
7. Tables hand-rolled with `rounded-xl` + panel-alt hover → align to table rules above (or `<DataTable>`).

## Out of scope (do NOT touch)
- `god-dashboard/**`, `frontend/src/pages/admin/**` premium components (separate visual system),
  `landing_page/**`, infra files. Dark palette values themselves (P1) stay as-is.
- Don't change logic, data fetching, i18n keys, routes, or test files — visual/token only.

## Per-file workflow
Read → apply find/fix → keep diffs minimal & token-driven → `cd frontend && npx tsc --noEmit` must stay 0.
Report: files changed + which rules (1–7) applied + any intentional skips.

## Orchestration (agents & gates)
- **Lead (this session)**: shell (`Layout.tsx`), shared components, pilot pages (WorkOrders, Dashboard), index.css.
- **Sweep**: parallel subagents, one per page cluster, each following rules 1–7, each tsc-verified.
- **Gate**: `fixer-control` (14-step) → fix to zero → `neryth-tester` (production gate).
- **Verify**: dev server + chrome-devtools screenshots, light **and** dark. Then SSH server rebuild + swap.
