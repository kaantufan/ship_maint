# /fix-password-visibility — Phase 2.2

**Agent:** neryth_fixer
**Phase:** 2 (Core Feature Changes)
**Estimated Time:** 1h

## Objective
Company owner (SYSTEM_ADMIN) should be able to see personnel passwords after creation and after password reset.

## Current Behavior
Password is auto-generated and returned once during creation, but may not be clearly displayed.

## Implementation

### Backend
1. Ensure `POST /personnel` returns the plaintext password in the response (one-time only)
2. Ensure `POST /personnel/:id/reset-password` returns the new plaintext password
3. These passwords are NEVER stored in plaintext — only the bcrypt hash is stored
4. Add API endpoint: `GET /personnel/:id/can-view-password` — always returns false (password is only available at creation/reset time)

### Frontend: Personnel Page
1. After successful personnel creation:
   - Show a modal/dialog with the generated credentials
   - Display email and password in a clear, copyable format
   - Add "Copy Password" button (clipboard API)
   - Add "Copy All Credentials" button
   - Add prominent warning: "This password will not be shown again. Please save it now."
   - Add "Send via Email" button (triggers welcome email)
   - Modal should NOT be dismissable by clicking outside — require explicit "I've saved the credentials" button

2. After successful password reset:
   - Same modal pattern with new password
   - Warning about old password being invalidated

### UI Design
Follow Neryth 3.1 design system:
- Modal with glass effect
- Password displayed in monospace font, large size
- Copy button with confirmation animation
- Warning banner in amber color

## Validation
- Build passes
- Password visible after creation
- Password visible after reset
- Copy to clipboard works
- Modal cannot be accidentally dismissed
