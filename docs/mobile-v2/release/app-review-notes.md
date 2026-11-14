# Neryth CMMS for iPhone: App Review notes, App Privacy answers and age rating

Date: 2026-11-15. Applies to iOS build 4 (`CFBundleVersion` 4, version 1.0.0, bundle `com.neryth.cmms`, iPhone only). Status: **DRAFT for the owner; nothing here has been submitted.** Replace every `[[OWNER: ...]]` field. Never write real credentials into this file; they go into the protected "Sign-In Information" fields of App Store Connect.

The earlier [store review packet draft](store-review-packet-draft.md) (2026-09-05) still holds the Android download instructions and the broader evidence list. For iOS review, this file replaces its "English reviewer notes": that draft predates the open Free plan on the web and says there is "no public registration".

Guidelines this file is written against: 2.1 (complete app, working demo account), 2.3 (accurate metadata), 3.1.1 and 3.1.3(c)/(f) (no purchase calls to action, no steering), 4.2, 5.1.1 (privacy, account deletion), 5.1.2.

## 1. Before you submit (owner steps, in this order)

1. Deploy the backend and the landing page from this branch (the in-app legal pages are part of the landing build; the seeding command is part of the backend image).
2. Create the review workspace on the website: free sign-up with a company e-mail you control, verify the e-mail, sign in once on the web. Keep it unused otherwise; it must stay on the Free plan and younger than 30 days when you seed it.
3. Dry run, then apply, inside the production backend container (the command refuses any workspace that is not Free, is older than 30 days, or already has work orders):

   ```bash
   docker compose -f docker-compose.prod.yml exec backend node dist/scripts/seedReviewDemo.js --company <workspace> --dry-run
   docker compose -f docker-compose.prod.yml exec backend node dist/scripts/seedReviewDemo.js --company <workspace>
   ```

   The second command prints the nine asset scan URLs. Running it again on the same workspace changes nothing.
4. Sign in on the web as the owner, open the facility's QR label sheet (Assets, QR labels) and save the label for **Circulation pump P-101**. Attach that image to the App Review submission (the review team cannot reach your web session).
5. Sign in on a clean iPhone with the real build and walk through section 3 once. The dates are relative to the moment you seed: the two "due today" orders are overdue the next day. Seed shortly before you submit and tell the reviewer nothing else about dates.
6. In App Store Connect answer the export-compliance questions for this build yourself (they are a per-build answer; nothing is declared in `app.json`).

## 2. Ready-to-paste App Review notes (English)

> **What the app is.** Neryth CMMS is a maintenance work companion for the employees of organisations that use Neryth, a maintenance management service sold to organisations (B2B). Technicians open the work assigned to them, answer checklist steps, enter meter readings, attach photos and complete the job, also without a network connection.
>
> **Accounts.** The app has no sign-up. An account belongs to a workspace that an organisation created on our website, where organisations can start on a free plan that has no card and no time limit. The people in the organisation then sign in to the app with the workspace name, their e-mail and their password.
>
> **No purchases.** The app contains no in-app purchase, no price, no subscription screen and no link to buy anything, and it does not point users to a website to pay. Paid plans do not exist yet. When they do, they will be sold to organisations on our website only (guideline 3.1.3(c) and (f)); the app will simply keep working for the organisation's members.>
> **How to sign in.** Workspace `[[OWNER: workspace]]`, e-mail `[[OWNER: e-mail]]`, password `[[OWNER: password]]` (also in the Sign-In Information fields). The account is the workspace owner (administrator) and owns the demo data. Face ID is optional and off by default; no biometric enrolment is needed to use the app. The first screen after sign-in asks you to tap "Unlock"; this opens the app's local encrypted store.
>
> **What to try.**
> 1. After sign-in, tap **Unlock** if asked. Facility "Main Plant" opens (select it if asked).
> 2. In **My Work**, open "Circulation pump P-101: 500 hour service" (overdue). Tap **Yes** or **No** on each checklist step. The last step asks for the pump's running-hours reading: enter `1300`.
> 3. Add a photo when offered (the camera asks for permission; denying it only hides the camera step) and complete the job. The result shows whether the server confirmed it.
> 4. Open **Assets**, tap the camera icon and scan the attached QR image of "Circulation pump P-101" (or search the asset by name). The asset opens.
> 5. Offline: switch on airplane mode, open "Switchboard SB-301: thermal scan", answer the steps and save. The app says the work is stored on the device and not yet confirmed. Switch the network back on; the status changes to confirmed after sync.
> 6. **More** shows account, devices, language, notifications and privacy. Push notifications are optional and only requested when you tap "Enable operational notifications".
>
> **Account deletion** is in-app: **More, Privacy and account, Request account deletion** (current password required). It signs the account out of every device at once and locks it. Please do not use it on this review account unless you want to test it; the same screen links to a page explaining how deletion works.
>
> **Links in the app** open the system browser: privacy policy and account-deletion information (chrome-less pages on neryth.com: `/en/legal/app/privacy/`, `/en/legal/app/account-deletion/`), and "Forgot password?" on the sign-in screen (our web password-reset form for the workspace).
>
> **Contact.** `[[OWNER: name, phone, e-mail monitored during the review window]]`. The backend stays available for the whole review.

### Contact and metadata fields

| Field | Value |
|---|---|
| Review contact (first name, last name, phone, e-mail) | `[[OWNER]]` |
| Sign-in required | Yes. Workspace, e-mail, password as above |
| Privacy Policy URL (App Store Connect) | `https://neryth.com/en/privacy/` (the canonical public page; the in-app copy is `https://neryth.com/en/legal/app/privacy/`) |
| Support URL | `[[OWNER: https://neryth.com/en/contact/ or a support page]]`; support e-mail printed on every legal page: `support.neryth@gmail.com` |
| Marketing URL | `[[OWNER: optional, https://neryth.com/en/]]` |
| Account deletion information | `https://neryth.com/en/account-deletion/` (in-app copy: `https://neryth.com/en/legal/app/account-deletion/`) |
| Turkish equivalents | `https://neryth.com/tr/gizlilik/`, `/tr/kullanim-kosullari/`, `/tr/hesap-silme/`; in-app copies under `/tr/legal/app/` |

Do not describe free sign-up, plans or prices in the app description, screenshots or subtitle; keep metadata about what the app does for employees (guideline 2.3).

## 3. What a reviewer sees on first run (verified from source, not on a device)

| Step | Behaviour | Evidence |
|---|---|---|
| Sign in | Workspace, e-mail, password. Footer: "Your organisation provides your account." plus a Privacy link. No sign-up, plan or price text. | `mobile/src/components/MobileSignIn.tsx` |
| Free-plan owner | Access state `ACTIVE`, mode `FULL`. The Free graph is recognised explicitly (no trial dates, no period end). `apiAccess: no` on Free does not apply: it only gates API keys and webhooks. | `backend/src/services/mobileAccountAccessService.ts` (`isOpenFreeEnrollmentCoherent`) |
| Unlock | Biometrics are off by default; "Unlock" opens the local store with a device key. No enrolled Face ID needed. | `mobile/src/app/(tabs)/_layout.tsx`, `mobile/src/security/biometricVault.ts` |
| Facility | Administrators see every active facility; one facility is selected automatically, several ask once. With none, the app now explains that no facility is assigned (build 4) instead of showing only a device button. | `mobile/src/runtime/facilitySelection.ts`, `_layout.tsx` |
| Camera, notifications | Requested only when the reviewer taps the QR or photo control, or "Enable operational notifications". Denial leaves a cancel path. | `AssetsBoard.tsx`, `EvidenceCamera.tsx`, `delivery/notifications.ts` |
| Offline first launch | Sign-in needs a connection; without one it says "Cannot connect. Check your internet connection and try again." | `runtime.signIn.connectionFailed` |

## 4. App Privacy ("nutrition label") answers

Source: `docs/audit/_raw/mobile-app-data-map-2026-11-14.md`, re-checked against `mobile/app.json` and the code on this branch. The app has no analytics, advertising, attribution or crash-reporting SDK, and the only network destination is the Neryth API. All collected data is linked to the signed-in person and is not used for tracking.

**Do you or your third-party partners collect data from this app?** Yes.
**Tracking** (`NSPrivacyTracking`): No. No tracking domains.

| Apple data type | Collect? | Linked | Tracking | Purpose | Where it comes from |
|---|---|---|---|---|---|
| Contact Info: Name | Yes | Yes | No | App Functionality | Display name from the account |
| Contact Info: Email Address | Yes | Yes | No | App Functionality | Sign-in identifier |
| Identifiers: User ID | Yes | Yes | No | App Functionality | Principal id |
| Identifiers: Device ID | Yes | Yes | No | App Functionality | Random installation id, device public key, push token |
| User Content: Photos or Videos | Yes | Yes | No | App Functionality | Evidence photos the user takes and attaches |
| User Content: Other User Content | Yes | Yes | No | App Functionality | Checklist answers, meter readings, comments, attached PDFs, drawn signatures, deletion reason |
| Diagnostics (crash, performance, other) | No | n/a | n/a | n/a | No crash or analytics SDK |
| Usage Data, Browsing or Search History | No | n/a | n/a | n/a | Not collected |
| Location, Contacts, Health, Financial, Purchases, Sensitive Info | No | n/a | n/a | n/a | No such permission or field; location and ad-id are blocked on Android |
| Biometric data | No | n/a | n/a | n/a | Face ID is evaluated by iOS; the app only receives success or failure |

Open question for the owner: the server keeps the request IP address and user agent in login-attempt and activity logs (`mobileAuthService.ts`, `mobileDeletionService.ts`). Apple has no "IP address" type; decide with your reading of Apple's definitions whether this needs a Device ID or Other Diagnostic Data entry. The shipped privacy manifest (`NSPrivacyCollectedDataTypes`) lists exactly the six rows marked "Yes" above and must stay equal to the label.

## 5. Age rating questionnaire

All answers follow from the code. Expected rating: **4+**.

- [ ] Parental controls: No. Age assurance: No.
- [ ] Unrestricted web access: **No.** The app opens only fixed pages in the system browser (privacy, account deletion, password reset, an organisation support link from the server). It has no in-app browser.
- [ ] User-generated content: **No** for public content. Work comments, answers and photos are visible only to members of the same organisation and are not shared publicly.
- [ ] Messaging and chat: **No** between users. Work-order comments are records, not a chat feature.
- [ ] Advertising: **No.**
- [ ] Violence (cartoon, realistic, graphic), horror and fear, sexual content and nudity, profanity or crude humour, mature or suggestive themes: **None.**
- [ ] Alcohol, tobacco or drug use or references: **None.**
- [ ] Simulated or real gambling, contests, loot boxes: **None.**
- [ ] Medical or treatment information, health or wellness topics: **None.**
- [ ] Mentions of guns or other weapons: **None.**

## 6. Residual risks to read before submitting

- The app links no Terms page: the Terms text names planned paid plans and a future payment provider, so nothing reachable from inside the app may point to it. Keep it that way (sign-in footer and More → Privacy carry only the Privacy and account-deletion links).
- "Forgot password?" opens the web form on the app origin. That form links back only to the web sign-in page, which offers organisations the free sign-up. It contains no plan or price content.
- The seeding command assigns work to the owner, who is an administrator. An administrator sees all work in the facility, which is what the reviewer should see. A technician account would additionally need a facility assignment.
- The account deletion screen only starts a request; fulfilment is manual (see `docs/audit/_raw/account-deletion-flow-2026-11-14.md`). Keep the public promise (30 days) and a monitored support inbox.
