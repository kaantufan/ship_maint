# Neryth V7 landing media scope

## Current decision

The V7 public artifact ships one responsive hero art direction only. The desktop and mobile masters were generated independently, visually reviewed at high resolution, and encoded as AVIF/WebP variants. The generated public manifest records the review as `hold`: local visual QA passed, but a human production sign-off is still required before publishing the media as final brand photography.

## Deliberate sector-media hold

The sector atlas currently stays text-first and evidence-led. No sector image is fabricated by duplicating or recolouring the hero frame. A sector-specific image can enter a later release only when it has its own approved source, provenance, intrinsic dimensions, alt text, and budget entry. This prevents an atmospheric pump-room photograph from implying sector-specific customer proof.

## Acceptance checklist for the next media pass

- supply one independently composed frame per approved sector (or an explicitly approved licensed source);
- record owner/source, reviewer, review date, customer-data flag, embedded-text flag, and rights status;
- encode responsive AVIF/WebP variants with stripped metadata and measured byte budgets;
- wire each `imageKey` only after the sector atlas content and visual QA are ready;
- replace the manifest `hold` status only after human production acceptance.
