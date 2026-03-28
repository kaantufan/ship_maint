# /add-email-verification — Phase 2.1

**Agent:** neryth_fixer
**Phase:** 2 (Core Feature Changes)
**Estimated Time:** 3h

## Objective
When a company owner (SYSTEM_ADMIN) creates personnel, the entered email must be verified as real, and a welcome email must be sent.

## Implementation

### Backend: Email Verification

#### Step 1: Verify Email Exists (MX Record Check)
Create `backend/src/utils/emailVerifier.ts`:
```typescript
import dns from 'dns';

export async function verifyEmailDomain(email: string): Promise<{ valid: boolean; reason?: string }> {
  const domain = email.split('@')[1];
  if (!domain) return { valid: false, reason: 'Invalid email format' };

  try {
    const mxRecords = await dns.promises.resolveMx(domain);
    if (!mxRecords || mxRecords.length === 0) {
      return { valid: false, reason: 'Email domain has no mail server (MX record)' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Email domain does not exist' };
  }
}
```

#### Step 2: Modify Personnel Creation
In `backend/src/routes/personnel.ts` POST handler:
1. Before creating user, call `verifyEmailDomain(email)`
2. If invalid, return 400 with error: `EMAIL_DOMAIN_INVALID`
3. If valid, create user and send welcome email

#### Step 3: Send Welcome Email
In `backend/src/services/emailService.ts`, add:
```typescript
export async function sendWelcomeEmail(params: {
  to: string;
  name: string;
  companyName: string;
  temporaryPassword: string;
  loginUrl: string;
}) {
  // HTML template with:
  // - Welcome message
  // - Company name
  // - Login credentials (email + temporary password)
  // - Link to login page
  // - Note: "Please change your password on first login"
}
```

### Frontend: UI Updates
In the personnel creation form:
1. Add a "Verify Email" button next to the email input
2. Show verification status: checking (spinner), valid (green check), invalid (red X + reason)
3. Block form submission if email not verified
4. Show the generated password in a copyable field after creation
5. Add "Send Credentials Email" button (calls email endpoint)

### Error Codes to Add
- `EMAIL_DOMAIN_INVALID` — MX record check failed
- `EMAIL_VERIFICATION_FAILED` — DNS lookup failed
- `EMAIL_ALREADY_EXISTS` — Email already registered (existing code)

## Important Notes
- MX check does NOT verify the specific mailbox exists — only that the domain accepts mail
- For dev/test, allow `@example.com` and `@test.com` domains to bypass MX check
- Keep the verification async and non-blocking (don't slow down the form)
- Rate limit verification endpoint to prevent email enumeration

## Validation
- Build passes
- Personnel creation flow works end-to-end
- Invalid email domains are rejected
- Welcome email sent (verify with ethereal.email in dev)
