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

## Implemented product crosswalk

The approved prompt above remains the design-session input. Use this crosswalk when turning a design exploration into an implementation proposal; it records the current reusable source boundaries and prevents prototypes from inventing a second design system.

| Product responsibility | Reusable implementation |
|---|---|
| Screen shell and operational truth | `AppScaffold`, `RuntimeScaffold`, `OperationalContext` |
| Projection and failure states | `FieldProjectionState`, `FieldStatePanel`, `AccessibleStateMessage` |
| Operational records and actions | `FieldRecordCard`, `StatusLabel`, `FoundationPanel` |
| Actions, grouped lists and segmented views | `Button`, `ListSection` / `ListRow`, `SegmentedControl` |
| Pinned action footer and tablet list-detail | `PinnedFrame` (scrolling body plus a footer that stays on screen), `ListDetailLayout` / `useListSelection` (Work facility and requests segments, Approvals and Assets on tablets; assigned work stays full-screen task mode) |
| Assigned work and completion | `ProductionMyWork`, `AssignedWorkList`, `WorkExecutionRunner` |
| Evidence capture | `EvidenceCamera`, `EvidenceSignature`; document selection remains a bounded runtime action |
| Recovery | `SyncCenter`, `RecoveryActionButtons`, `DeviceRecoveryPanel`, `LogoutRecoveryGate` |
| Account and settings | `AccountAccessPanel`, `PrivacyStatusCard`, `AccountSettingsCard`; the Account root keeps profile, sync center, facility radios, appearance radios, device recovery and sign-out inline as `ListSection` groups, and only Security (`MoreSecuritySection`) and Privacy (`MorePrivacySection`) open as sub-pages |

Do not merge or rename truthful states for visual convenience. Designs must keep loading, empty, offline-no-cache, verified stale, permission denied, interrupted, queued, partial, conflict, rejected, recovered, server error and rate-limit states distinct. A queued or partial operation is not server-applied; recovered data must retain its durable receipt boundary. Rate-limit guidance is announced once while its visual countdown remains non-live.

The phrase “offline-first” in the approved prompt means scoped work execution under a valid cached device/facility authority. It does not mean every operation is offline. Request creation, QR authorization, supervisor approval/correction, device revocation and privacy mutations remain online-only.

## Token and responsive contract

Use `mobile/src/design/tokens.json` through the theme layer, not copied literals:

- `size.minimumTouchTarget`: 48 and `size.minimumOperationalRow`: 56;
- `type.maximumScale`: 2;
- `accessibility.focusIndicatorWidth`: 3 with `accessibility.minimumNonTextContrast`: 3;
- `breakpoint.tablet`: 768;
- spacing scale `space.xs` through `space.xxl` and radius scale `radius.sm` through `radius.pill`.

The tab shell keeps five route IDs (`my-work`, `work`, `assets`, `inbox`, `more`) but technicians see four tabs: reviewers (`canReviewWork`) also get Approvals (`work`), and unauthorized tabs are hidden with `href: null`. Tab labels are Work, Approvals, Assets, Notifications and Account. Labels sit below icons at every width. At ≥768pt width and ≥600pt height the bottom bar becomes a left rail (`tabBarPosition: 'left'` with the `material` variant, because expo-router rejects `uikit` + left + `below-icon`); a landscape phone such as 932×430 keeps the bottom bar. The rail is 112pt wide and grows with text scale up to 160pt. At 200% text, reserve two scaled label lines plus icon, item/bar padding and the bottom safe-area inset (bottom bar) or the scaled rail width (rail); do not switch tablet labels beside icons. Use logical layout and `writingDirection: auto`; never manually reverse route order for Arabic.

Camera and QR frames use the shared responsive capture policy for 360×800, 768×1024, 1024×768 and 1280×800 at normal and 200% text. Dense rows wrap into responsive grids only when content remains readable. Every status needs text/non-color semantics, every error needs localized bounded copy, and reduced-motion behavior comes from the global setting rather than one-off animation branches.
