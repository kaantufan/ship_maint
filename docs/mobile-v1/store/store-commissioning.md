# Store Commissioning Packet

Status: **DRAFT — DO NOT SUBMIT**
Owner: Mobile release owner + Privacy owner
Metadata source: [`metadata.json`](./metadata.json)

## Distribution model

- The App Store and Google Play listings are public so invited crew can find the app.
- Authentication remains invite-only B2B. There is no public self-registration path.
- The app has no in-app purchase, advertising SDK, ad identifier use, or App Tracking Transparency prompt in the current source inventory.
- Store availability is not authorization. Backend tenant, principal, facility, device, feature-flag, and offline-lease checks remain authoritative.
- A public listing must never imply that an uninvited person can use the service.

## Localization strategy

English is the canonical source. Turkish is owner-critical and Arabic is included as a complete copy draft because the locale resource exists, even though the current product language picker still excludes Arabic pending RTL layout work.

| Locale group | Commissioning state | Release rule |
|---|---|---|
| English, Turkish, Arabic | Complete copy drafts in `metadata.json` | Human linguistic, legal, UI-fit, and screenshot review is still required before submission. |
| German, Spanish, French, Japanese, Korean, Portuguese, Russian, Chinese | Not authored in this task | Human transcreation from approved English copy, terminology review, device screenshot capture, and metadata validation are required. Do not submit machine-translated filler. |

Apple permits localized app information and Google Play permits localized store listings. Locale availability and screen-reader/RTL behavior must be verified on the exact release build, not inferred from JSON parity.

## Screenshot truth contract

Screenshots must be captured from the signed release candidate against a synthetic demo tenant. No mockup may be presented as live product behavior. Device chrome, language, visible timestamps, status labels, and server state must agree.

Required screenshot storyboards for English, Turkish, and Arabic:

1. Assigned work list scoped to the demo user's authorized vessel/facility.
2. Work detail and checklist without customer names, real vessel identifiers, or production data.
3. Manual meter entry clearly described as crew-entered data.
4. Private evidence capture with a synthetic object and no EXIF/location disclosure.
5. Offline result labeled **Saved on this device** / **Bu cihaza kaydedildi** / **حُفظ على هذا الجهاز**.
6. A different, synchronized record labeled **Server received** / **Sunucuya ulaştı** / **استلمه الخادم**.

Do not merge screenshots 5 and 6 into an ambiguous "synced" success claim. The screenshot evidence ledger must record build number, commit, tenant fixture, device/OS, locale, capture time, and source screen.

## Demo tenant for review

Provision a synthetic, isolated review tenant only after the release candidate is frozen:

- one synthetic maritime company and one vessel/facility;
- one least-privilege technician reviewer account and, only if required, a manager account;
- 6–10 deterministic work orders covering assigned, offline-save, server-received, manual-meter, and private-evidence states;
- no production names, email addresses, equipment serial numbers, photos, attachments, or telemetry;
- a short-lived offline authorization lease and one revocation scenario;
- credentials delivered only through the store's protected review-notes field, never committed, emailed in plain text, or embedded in screenshots;
- reset procedure, expiry time, owner, monitoring window, and emergency revoke procedure recorded in the private release ticket.

Review notes must explain invite-only access, the demo workflow, offline/server status semantics, privacy-policy URL, support contact, and account-deletion path. Apple requires full review access or a functional demo mode; a dead login screen is a rejection speedrun.

## Pilot commissioning

### Apple TestFlight

1. Upload the signed candidate and complete export-compliance/privacy declarations.
2. Internal group: release, security, privacy, support, and operations; keep well below Apple's 100-internal-tester limit.
3. External pilot: named customer participants only, after Beta App Review; never use public-link enrollment for the invite-only B2B pilot.
4. Collect crash, sync, privacy, device-loss, and support evidence for at least the observation window in the rollout matrix.

### Google Play

1. Use internal testing first, below the 100-tester limit, then a named closed-test track.
2. Complete Data Safety and account-deletion declarations before production even if an internal-only app temporarily does not display them.
3. Keep tester lists private and revoke access after the pilot.

## Submission blockers

- Source-configured and clean-prebuild iOS Privacy Manifests match; the signed
  archive privacy report and embedded SDK manifests have not been reconciled.
- Apple Privacy Nutrition Label and Google Data Safety forms have not been reconciled against the signed binary and backend behavior.
- App Review/Play review demo tenant and deletion web URL have not been commissioned.
- EN/TR/AR copy has not completed human/legal review; eight additional locale packs are absent.
- Screenshots have not been captured from a signed candidate.
- Signing, notarization/store validation, artifact attestation, device matrix, and pilot have not run.

## Official references

- [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- [Apple app-information field limits](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information)
- [Apple localization](https://developer.apple.com/help/app-store-connect/manage-app-information/localize-app-information/)
- [Apple TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/)
- [Google Play store-listing guidance](https://support.google.com/googleplay/android-developer/answer/13393723)
- [Google Play testing tracks](https://support.google.com/googleplay/android-developer/answer/9845334)
- [Google Play localized store listings](https://support.google.com/googleplay/android-developer/answer/9844778)
