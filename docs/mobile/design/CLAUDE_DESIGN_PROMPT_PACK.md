# Neryth Mobile Claude Design Prompt Pack

Use the master prompt unchanged at the start of a design session. Append exactly one wave addendum for the scope being explored. Prototype output remains design evidence only until accessibility, authorization, localization, and real-device review are complete.

## Master prompt

```text
Design a production-grade iOS and Android field-operations app named “Neryth CMMS”.

This is not a miniature desktop admin dashboard. It is a fast, offline-first CMMS task runner for technicians, requesters, supervisors and operational admins across 11 facility sectors.

Platforms and frames:
- iPhone 390x844 and 430x932
- Android phone 360x800 and 412x915
- iPad 768x1024
- Rugged Android tablet 1280x800
- Include phone portrait and tablet portrait/landscape.
- Produce both LTR and Arabic RTL examples.

Visual language:
- Industrial, calm, trustworthy and information-dense.
- Light default with a complete dark mode.
- Background #F6F8FA, surface #FFFFFF, primary text #0F172A,
  muted text #475569, border #D8E0E8, action cyan #0891B2,
  success #15803D, warning #B45309, critical #B91C1C.
- Use cyan only for interaction and emphasis.
- No purple/pink gradients, glassmorphism, floating particles,
  emoji CTAs, sparkle/lightning AI icons or generic AI-dashboard styling.
- Use platform-appropriate system icons with identical meanings.

Accessibility:
- Minimum 48dp touch targets and 56dp operational rows.
- WCAG 2.2 AA contrast.
- 200% text scaling without clipped actions.
- VoiceOver, TalkBack, Switch/Voice Control and reduced-motion support.
- Never communicate status with color alone.
- Every gesture must have a visible button alternative.

Product constraints:
- Always show active facility, signed-in identity, connection state,
  last successful sync and Saved / Pending / Syncing / Needs action status.
- Offline completion must feel normal, not like an error state.
- Never imply that locally saved data has reached the server.
- Show role-denied and facility-revoked states safely.
- Photos, notes and signatures are operational evidence, not decoration.
- Do not invent AI, sensor, billing or desktop-admin capabilities.

For every screen provide loading, empty, offline-no-cache, stale,
permission-denied, interrupted-draft, queued, partial-upload, conflict,
rejected and recovered states. Produce a reusable component inventory,
token sheet, spacing/typography rules and responsive behavior notes.
```

## Wave addenda

- **Dalga 1 — Foundation:** Secure launch, workspace login, biometric vault unlock, revoked device, role/facility/language confirmation, offline readiness, navigation shell ve My Work.
- **Dalga 2 — Task runner:** Work card, inline checklist, numeric meter, photo/file, signature, timer, pause, defer/omit, completion review, immutable receipt, correction ve conflict çözümü.
- **Dalga 3 — Operations:** Request creation/tracking, asset list/detail, contextual QR, inventory consumption, comments, Inbox, manager approval ve admin operational view.
- **Dalga 4 — Recovery/store:** Sync Center, retry/quarantine/recovery, low storage, lost-device guidance, privacy/deletion request, accessibility settings ve mağaza screenshot setleri.

Each wave must state that accessibility review, role-matrix review, EN/TR/AR content expansion, and real-device prototype testing are required before conversion into product code.
