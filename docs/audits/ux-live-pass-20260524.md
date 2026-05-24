# UX Live Verification Pass — 2026-05-24

**Phase:** 1.5 Task 1.5.4
**Chrome MCP status:** NEEDS_KAAN_PAIRING — mcp__chrome-devtools__* tools not
available in this agent session. Manual verification steps documented below.

---

## Chrome MCP Pairing Instructions

To run the full automated verification pass, Kaan should:

1. Install the chrome-devtools-mcp extension in Chrome (see `.mcp.json` config).
2. Open `https://app.neryth.com` in Chrome.
3. Enable the MCP connection in the extension.
4. Re-run this Phase 1.5 agent session with Chrome paired.

The automated pass will:
- Navigate to each flow listed below
- Record `document.activeElement` state at each step
- Capture `console.error` / `console.warn` messages
- Take screenshots of any anomaly

---

## Manual Verification Checklist

Run these flows manually in production (`https://app.neryth.com`) or on the
dev server (`http://localhost:5173`).

### B6 — Modal focus thrash fix

- [ ] Navigate to Work Orders
- [ ] Click "+ Create Work Order"
- [ ] Modal opens → verify cursor is in the **Title** input (not the X button)
- [ ] Type "abcdefg" — verify cursor stays in the Title field throughout
- [ ] Tab through other fields — verify focus trap cycles within the modal
- [ ] Press Escape — verify modal closes and focus returns to the Create button

**Expected after fix:** Title input is focused on open. Typing does not cause
focus to jump to the X close button.

**Also verify (regression check):**
- [ ] Inventory → New Item modal → title input focused on open
- [ ] Suppliers → New Supplier modal → first field focused on open

### B7 — Chatbot input focus loss fix

- [ ] Click the chat FAB (bottom-right)
- [ ] Type a test message in the chat input
- [ ] Press Enter to send
- [ ] Wait for the AI response (typing indicator, then response text)
- [ ] Verify: after response arrives, cursor is still in the chat input
- [ ] Type another message without clicking — verify it works immediately

**Expected after fix:** After sending a message, the chat input retains focus
throughout the loading cycle. No need to re-click the input.

### B8 — URL param sync on modal close

- [ ] Navigate to Dashboard
- [ ] Click the "Create Work Order" quick-action button
- [ ] Verify URL changes to `/work-orders?create=true`
- [ ] Modal opens
- [ ] Click X to close the modal
- [ ] Verify URL changes to `/work-orders` (no `?create=true`)
- [ ] Press F5 / refresh the page
- [ ] Verify: page loads the Work Orders list, modal does NOT auto-open

**Expected after fix:** Closing the modal clears the URL param. Refresh is clean.

### B9 — PWA banner overlap with chatbot

- [ ] Wait for the PWA install banner to appear (may take 45 seconds, or trigger
      manually by setting `sessionStorage.setItem('pwa-install-test', 'true')` in
      DevTools and refreshing — the banner appears when `canInstall` is true)
- [ ] With the banner visible, click the chat FAB
- [ ] Verify: the install banner disappears (hidden while chat is open)
- [ ] Close the chat panel
- [ ] Verify: the install banner reappears

**Expected after fix:** No visual overlap between the install banner and the chat panel.

### Console error check

Open DevTools → Console. Filter by: `error|warning|React|hydration`

- [ ] No React warnings about component refs or keys
- [ ] No unhandled promise rejections
- [ ] No hydration mismatches
- [ ] No `Warning: Each child in a list should have a unique "key" prop`

### Facility switcher regression

- [ ] Switch facility using the header dropdown
- [ ] Navigate to Work Orders
- [ ] Open create modal — verify title input is focused (B6 not regressed)
- [ ] Open chatbot — verify no overlap issues (B9 not regressed)

---

## Automated test results (local)

All 93 vitest tests pass:
- `src/components/Modal.test.tsx` — 6 tests (B6 selector order, focus retention,
  Escape key, Tab trap, backdrop click)
- `src/components/chat/ChatPanel.test.tsx` — 5 tests (B7 readOnly, focus retention,
  loading style attributes)
- Existing snapshot and hook tests unchanged — 82 tests

---

## Status

NEEDS_KAAN_PAIRING — Chrome MCP browser session required for automated verification.
All code fixes are complete and unit-tested locally.

**Action required from Kaan:**
1. Pair Chrome with MCP extension
2. Run the manual checklist above
3. Or trigger a re-run of this agent session with Chrome paired for automated pass
