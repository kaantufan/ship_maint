# /fix-theme-compat — Phase 3.2

**Agent:** neryth_fixer
**Phase:** 3 (Dashboard & UI Overhaul)
**Estimated Time:** 2h

## Objective
Fix text and UI elements that aren't properly visible in both light and dark modes.

## Procedure

### Step 1: Audit All Pages
Go through each page and component, checking for:
- Text that uses hardcoded colors instead of CSS variables
- Backgrounds that use hardcoded colors
- Borders that use hardcoded colors
- Icons that don't adapt to theme
- Form inputs with wrong background/text color in one mode

### Step 2: Common Issues Pattern
Look for these anti-patterns:

```tsx
// BAD: Hardcoded colors
<p className="text-gray-800">...</p>           // Invisible in dark mode
<div className="bg-white">...</div>            // Harsh in dark mode
<span style={{ color: '#333' }}>...</span>     // Doesn't adapt

// GOOD: CSS variable-based
<p className="text-[var(--n-text)]">...</p>
<div className="bg-[var(--n-panel)]">...</div>
<span className="text-[var(--n-text-secondary)]">...</span>
```

### Step 3: Search for Hardcoded Colors
```bash
# Find hardcoded text colors
grep -rn "text-gray-\|text-black\|text-white\|text-slate-" frontend/src/ --include="*.tsx" | grep -v "dark:" | head -50

# Find hardcoded backgrounds
grep -rn "bg-gray-\|bg-white\|bg-slate-" frontend/src/ --include="*.tsx" | grep -v "dark:" | head -50

# Find inline style colors
grep -rn "color:\|backgroundColor:" frontend/src/ --include="*.tsx" | head -30
```

### Step 4: Fix Patterns
For each found instance:
1. Replace with appropriate CSS variable
2. Or add `dark:` variant if using Tailwind
3. Or use the theme-aware utility classes defined in the design system

### Step 5: Check Specific Problem Areas
- Modal overlays and backdrops
- Form input placeholders
- Table headers and row alternation
- Status badges (ensure readable in both modes)
- Dropdown menus
- Toast notifications
- Empty state illustrations/icons
- Loading skeletons

### Neryth CSS Variables Reference
```css
--n-bg: app background
--n-panel: panel/card background
--n-panel-hover: panel hover state
--n-text: primary text
--n-text-secondary: secondary text
--n-text-muted: muted/placeholder text
--n-border: subtle borders
--n-accent: primary accent color
--n-warn: warning color
--n-crit: critical/danger color
--n-ok: success color
```

## Validation
- Toggle between light and dark modes
- Check every page for readability
- No invisible text
- No unreadable badges
- No harsh contrast jumps
- Build passes
