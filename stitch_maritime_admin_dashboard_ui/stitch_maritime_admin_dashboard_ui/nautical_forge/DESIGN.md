# Design System Strategy: The Maritime Monolith

## 1. Overview & Creative North Star
**Creative North Star: The Nautical Ledger**
This design system moves away from the generic "SaaS dashboard" aesthetic and toward a high-end editorial experience that evokes the precision of maritime engineering and the depth of the ocean. We are not just building a maintenance tool; we are building a "Command Monolith." 

The system achieves a premium feel through **Architectural Depth**. By rejecting standard grid lines in favor of tonal shifts and glassmorphism, we create an interface that feels carved from physical materials rather than rendered on a flat screen. We embrace data density not through clutter, but through a sophisticated hierarchy that prioritizes rapid legibility in high-stakes environments.

---

## 2. Colors & The Surface Manifesto

### The "No-Line" Rule
To achieve a signature, high-end look, **1px solid borders are strictly prohibited for sectioning.** Boundaries must be defined solely through background color shifts. For example, a sidebar should be defined by `surface-container-low` sitting against a `background` floor, rather than a grey line.

### Surface Hierarchy & Nesting
Treat the UI as a series of physical layers. We use the `surface-container` tiers to create a "nested" depth:
- **Level 0 (Floor):** `background` (#f8f9fb / #0d0d0d)
- **Level 1 (Sections):** `surface-container-low`
- **Level 2 (Primary Cards):** `surface-container-lowest` (This creates a "lifted" effect via contrast)
- **Level 3 (Interactive Elements):** `surface-container-high` or `highest`

### Glass & Gradient (The Soul of the System)
To move beyond a "standard" feel, all primary stat cards and floating modals must utilize **Glassmorphism**:
- **Light Mode:** Use `surface-container-lowest` at 80% opacity with a `backdrop-blur` of 12px.
- **Dark Mode:** Use `surface-1A1A1A` at 75% opacity with a `backdrop-blur` of 16px.
- **Signature Accents:** Use the primary-to-secondary gradient for CTAs. 
  - *Light Mode:* Deep Forest Green (#1A5C3A) → Teal (#0D9488) at a 135° angle.
  - *Dark Mode:* Warm Gold (#F5C842) → Amber (#D97706) at a 135° angle.

---

## 3. Typography: Editorial Authority
The system pairs **Manrope** (Display/Headlines) with **Inter** (Body/Labels) to balance editorial sophistication with technical utility.

*   **The Command Scale:** Use `display-md` or `headline-lg` for mission-critical vessel stats. These should always be in Manrope with tight letter spacing (-0.02em).
*   **The Technical Scale:** All data grids and maintenance logs use Inter. Use `body-sm` for high-density data tables to ensure maximum information visibility without visual fatigue.
*   **Hierarchy:** `title-lg` should be used for card headers to provide a clear "anchor" for the eye before diving into the granular data below.

---

## 4. Elevation & Depth: Tonal Layering

### The Layering Principle
Depth is achieved by "stacking" tones. Instead of shadows, place a `surface-container-lowest` card on a `surface-container-low` background. This creates a soft, natural lift.

### Ambient Shadows
Shadows are reserved for "Active" states (e.g., a dragged card or an open dropdown). 
- **Specifications:** `box-shadow: 0 12px 32px -4px rgba(0, 0, 0, 0.08)`. 
- The shadow color must be a tinted version of the `on-surface` color, never a generic neutral grey.

### The "Ghost Border" Fallback
In high-density data tables where separation is critical for accessibility, use a **Ghost Border**:
- **Token:** `outline-variant` at 15% opacity. 
- **Rule:** Never use 100% opaque borders.

---

## 5. Component Logic

### Buttons (The Kinetic Signature)
- **Primary:** Forest-to-Teal gradient (Light) / Gold-to-Amber (Dark). Border radius: `DEFAULT` (12px).
- **Secondary:** Surface-container-high with `on-surface` text. No border.
- **Interaction:** On hover, buttons should "lift" using a subtle ambient shadow rather than a color change.

### The "Maritime Stat" Card
Specifically for vessel maintenance KPIs:
- **Body:** Glassmorphic background.
- **Border:** Ghost Border (15% opacity `outline-variant`).
- **Accent:** A 4px vertical "Indicator Bar" on the left using the `primary` token to denote status.

### Input Fields
- **Background:** `surface-container-high`.
- **Border:** None (Use a 2px bottom-stroke of `primary` only when focused).
- **Styling:** Use `label-md` for floating labels to maintain a clean, architectural look.

### Lists & Data Grids
- **Constraint:** Forbid the use of horizontal divider lines. 
- **Solution:** Use alternating row colors (e.g., `background` and `surface-container-low`) or 12px of vertical padding (`spacing-md`) to define rows.

---

## 6. Do’s and Don’ts

### Do:
*   **Use Asymmetry:** Place high-level vessel summaries off-center to create a modern, editorial layout.
*   **Embrace Negative Space:** Even in "data-dense" environments, use `xl` (24px) margins between major surface containers.
*   **Color as Data:** Use `tertiary` (Warm Gold/Amber) exclusively for warnings and maintenance alerts to ensure they "pop" against the Deep Forest Green environment.

### Don’t:
*   **Don’t use 1px lines:** Do not use lines to separate the sidebar from the main content; use a background color shift.
*   **Don’t use pure black shadows:** Always tint your shadows with the primary brand hue to keep the "Maritime" atmosphere.
*   **Don’t use high-contrast backgrounds for text:** In Dark Mode, ensure secondary text uses `secondary-fixed-dim` to prevent "visual vibration" against the deep black background.