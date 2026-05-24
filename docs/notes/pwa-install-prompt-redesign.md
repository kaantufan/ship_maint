# V7.3 PWA Install Prompt Redesign (Option C)

**Context:** Phase 1.5 fixed the B9 overlap using Option A (hide banner when chat opens).
**This document:** Spec for the proper fix in V7.3 — Option C (inline the prompt).

---

## Problem (B9)

The floating PWA install banner (`InstallPrompt.tsx`) occupies the same bottom-right
corner as the `ChatLauncher` FAB + `ChatPanel`. When the chat panel opens, the install
banner overlays the chat content, partially blocking it.

**Option A (shipped in V7.2):** Hide the banner whenever `isChatOpen` is true.
Simple, zero risk, zero user-visible regression. The banner reappears when chat closes.

**Option A limitation:** The banner still competes for screen real estate with other
FABs (e.g. future quick-action buttons). Also, floating install banners are increasingly
seen as aggressive UX by users in 2026.

---

## Proposed V7.3 Solution — Option C: Inline Install Prompt

Move the install CTA out of the floating layer entirely. Two placements:

### 1. User Profile Dropdown Menu
Add an "Install App" menu item to the user profile dropdown (top-right avatar menu).
Only shows when `canInstall || isIOS`. On click, calls `promptInstall()`.

```tsx
// In user menu dropdown
{(canInstall || isIOS) && !isInstalled && (
  <DropdownItem
    icon={<DownloadSimple />}
    label={t('pwa.installApp')}
    onClick={handleInstall}
  />
)}
```

### 2. Settings > App Settings sub-page
Add an "Install Neryth App" card in Settings → App section. Includes the iOS
step-by-step instructions inline (no floating modal needed).

```tsx
// In Settings page (new "App" section)
<Card>
  <Card.Header>{t('settings.app.installTitle')}</Card.Header>
  <Card.Body>
    <InstallAppSection />  // handles canInstall / isIOS branching
  </Card.Body>
</Card>
```

---

## Migration plan

1. Remove the floating `<InstallPrompt />` component from `Layout.tsx`.
2. Add user menu entry + Settings section.
3. Remove `useChatStore` dependency from `InstallPrompt.tsx` (the Option A code).
4. Delete `frontend/src/components/InstallPrompt.tsx` or repurpose as a hook.
5. Add i18n keys: `pwa.installApp`, `settings.app.installTitle`, `settings.app.installDesc`.
6. Test: iOS Safari, Android Chrome, desktop Chromium.

---

## Files to change

- `frontend/src/components/InstallPrompt.tsx` — remove or repurpose
- `frontend/src/components/Layout.tsx` — remove `<InstallPrompt />`
- User menu dropdown component (wherever the profile menu lives)
- `frontend/src/pages/Settings.tsx` — add App section
- `frontend/src/i18n/locales/*.json` — new keys
- `frontend/src/store/chatStore.ts` — remove `isChatOpen` usage once Option A is gone

---

**V7.3 effort estimate:** 1 day
**Owner:** neryth-ux
**Priority:** P2 (UX polish, not a bug)
