# Neryth landing brand specification

This specification governs the generated bilingual landing page under
`scripts/landing`. It intentionally does not redefine the authenticated product
UI.

## Visual direction

Neryth uses a warm, paper-like editorial system with industrial documentary
imagery. The visual hierarchy should feel precise and grounded: large but
measured display type, thin structural rules, low radii, and restrained amber
signals. Dashboard-card walls, glossy SaaS gradients, sci-fi lighting, fake live
states, and oversized rounded pills are outside the system.

## Color tokens

| Role | Token | Value | Use |
|---|---|---|---|
| Primary paper | `--paper` | `#FBF8F1` | Page background |
| Soft paper | `--paper-soft` | `#F4EFE3` | Alternating sections |
| Deep paper | `--paper-deep` | `#EDE6D6` | Media placeholders and depth |
| Ink | `--ink` | `#1C1914` | Primary copy and dark CTA text |
| Amber | `--amber` | `#D98A2B` | Primary CTA and major signal |
| Dark amber | `--amber-dark` | `#B26B12` | Rules, indices, and small accents |
| Petroleum | `--petroleum` | `#0E6E89` | Focus, brand mark, and selected state |
| Footer | `--footer` | `#162B2E` | Dark editorial sections |

Body copy uses dark ink or `--ink-muted` on paper. Amber buttons always use dark
ink. Text targets WCAG AA 4.5:1; controls, borders, and focus indicators target
at least 3:1.

## Type

- Display: self-hosted Bricolage Grotesque subset, exposed as `Neryth Display`.
  Use for H1–H3, brand wordmark, and large editorial statements.
- Sans: self-hosted Hanken Grotesk subset, exposed as `Neryth Sans`. Use for body,
  controls, and navigation. Body copy never drops below 16px.
- Mono: self-hosted JetBrains Mono 600 subset, exposed as `Neryth Mono`. Use for
  eyebrows, indices, availability labels, and synthetic record IDs. Labels never
  drop below 12px.

The WOFF2 files include Latin and Turkish Latin Extended-A glyphs and total
91,284 raw bytes. No runtime font request is allowed. Licensing and source hashes
are recorded in `scripts/landing/font-licenses/README.md`.

## Shape, spacing, and controls

- Section spacing: `clamp(4.5rem, 9vw, 8.5rem)` with thin structural rules.
- Content width: 80rem maximum; reading copy stays near 38–48rem.
- Control radius: 2px. Card/media radius: 4px. Circular geometry is reserved for
  schematic markers, not containers.
- Buttons and interactive targets are at least 44×44px.
- Every section has one dominant action; secondary actions use text or outlined
  treatment.
- Keyboard focus is a visible 3px petroleum outline with 4px offset.

## Mark

The landing-owned `neryth-mark.svg` uses the official monochrome N silhouette:
two vertical pillars and the connecting diagonal from the product logo geometry.
It is rendered in petroleum and paired with the display-family Neryth wordmark.

## Imagery

Photography is photorealistic, editorial, and documentary: natural daylight,
real material texture, warm neutral/amber/petroleum grading, correct PPE, and
safe working behavior. Faces are secondary. Visible logos, registrations, serial
numbers, screen text, customer identifiers, watermarks, fake Neryth UI, badges,
and success metrics are prohibited. Images are explicitly representative, never
customer evidence. Task 2 media slots are stable hooks; approved responsive media
is integrated by the governed media pipeline only.

## Motion

- One-shot reveal: 16px vertical entry, 420ms, maximum 60ms between adjacent
  items.
- Hero ambient geometry: low-amplitude 19–24 second cycles.
- Media parallax: capped at 2.5% travel.
- Product tabs: user-controlled 320ms crossfade/clip transition.
- No autoplay, counters, typewriters, fake cursors, automatic tabs, or persistent
  attention motion.
- `prefers-reduced-motion: reduce` removes ambient animation, transforms,
  parallax, and morphing. Essential content remains visible without JavaScript.

## Accessibility and responsive behavior

The page keeps semantic landmarks, one H1, a skip link, sticky-anchor offsets,
keyboard-operable tabs, and an Escape/focus-trapped mobile drawer. Footer groups
are emitted open in HTML; JavaScript collapses them only on compact screens, so
no-JavaScript content remains visible. Long content becomes single-column before
copy or touch targets become cramped.
