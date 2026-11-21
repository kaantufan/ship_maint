# Neryth Mobile V2 — store review packet draft

Date: 2026-09-05. Status: **DRAFT — OWNER REVIEW REQUIRED; NOT SUBMITTED; RELEASE NO-GO**.

**2026-11-15 update:** for iOS App Review use [app-review-notes.md](app-review-notes.md) (current notes, App Privacy answers, age rating). This draft predates the open Free plan on the web, so its statements that the app has "no public registration" describe the app, not the organisation's web sign-up.

This packet prepares review copy and verification instructions. It does not attest a signed build, a physical-device pass, completed deletion, provider delivery, or store acceptance. Source commissioning is recorded separately in [2026-09-05-store-readiness.md](2026-09-05-store-readiness.md). Replace every `[[OWNER: ...]]` field before submission; keep credentials in the store's protected review-access fields, never in this file.

## Evidence classification

| Surface | Evidence available for this draft | Boundary |
|---|---|---|
| Source configuration | `com.neryth.cmms`; Android target/compile API 36 and minimum API 29; iOS minimum 16.4, iPhone-only for 1.0 (`supportsTablet: false`; tablet layouts exist but are not shipped); declared camera/Face ID purposes; tracking false; SQLCipher; production AAB and production APK profiles with commissioning validation | Configured behavior, not effective signed-manifest proof |
| Application flows | Workspace/password sign-in; server-authorized facility; assigned work; manual inputs; photo/PDF/signature evidence; offline receipts; deletion initiation/status | Inspected source, not an observed reviewer/device session |
| Artifact | No signed artifact supplied to this drafting task | Version/build numbers, hash, signing identity, entitlements, native dependencies and 16 KB compatibility remain unverified |
| Physical/provider | No phone/tablet or APNs/FCM receipt supplied here | Physical unlock, permission denial, offline restart/reconnect, accessibility and delivery remain required |
| Store/owner | Developer membership, store identifiers, reviewer accounts and legal decisions not supplied | Submission and publication remain blocked |

The existing English [Neryth privacy notice](https://neryth.com/en/privacy/) was reachable on 2026-09-05. Older statements that no public privacy URL exists are stale. Reachability does not establish that its mobile scope or deletion path is complete; review the companion [mobile privacy addendum](privacy-mobile-addendum-draft.md).

## Review-access worksheet

| Field | Owner input |
|---|---|
| Exact candidate | `[[OWNER: commit, tree, source inventory digest, build ID]]` |
| Version / iOS build / Android versionCode | `[[OWNER: values read from retained signed artifacts]]` |
| Review workspace/company | `[[OWNER: synthetic workspace sign-in value and company display name]]` |
| Facility and sector | `[[OWNER: synthetic authorized facility name; enabled sector/modules]]` |
| Reviewer sign-in | `[[OWNER: dedicated technician identifier and password in protected store fields]]` |
| Review work items | `[[OWNER: deterministic assigned work names and manual meter fixture]]` |
| Evidence samples | `[[OWNER: harmless object/photo, synthetic PDF, authorized fixture QR if QR is tested]]` |
| Separate deletion account | `[[OWNER: disposable synthetic account; use this last]]` |
| Review availability | `[[OWNER: functioning backend, review window, reset owner and monitored support contact]]` |
| Public policy / support / deletion URLs | `[[OWNER: final mobile-reviewed HTTPS URLs and approved support contact]]` |

Use a tenant containing only synthetic records; a technician must see only its assigned facilities. Add another role only if a review scenario needs it. Never make a reviewer super-admin. Verify credentials on the final release candidate before supplying them. Apple requires usable review access and an available backend for account-based apps. [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)

## English reviewer notes — copy after filling the worksheet

Neryth CMMS is a work companion for invited organization members. The public listing helps employees find the app; an existing organization account is required. The mobile app has no public registration, advertising or purchase flow. Organization and facility permissions determine the work and actions each member can access.

Use the synthetic workspace and technician credentials supplied in the protected review-access fields. Select `[[OWNER: facility]]` when prompted. All supplied records are demonstration data.

1. Sign in online with the workspace value, identifier and password. Confirm the displayed company/facility. Open **My Work** and choose `[[OWNER: assigned work item]]`.
2. Review the instructions, complete the available checklist and enter `[[OWNER: sample manual meter value and unit]]`. Values are entered by the technician; the app does not read physical sensors.
3. If testing evidence, photograph the supplied harmless object, select the synthetic PDF through the system document picker, or draw a test signature. Review and attach it. These are maintenance records; a drawn signature is not biometric login or an asserted certified electronic signature.
4. For offline review, first finish online sign-in and load the assigned work while the account has valid offline permission. Disconnect, edit the sample and use the device-save action. A local/durable device receipt means the server has **not** confirmed receipt. Reopen the app to check the retained sample, then reconnect and follow the displayed synchronization action. Only the **Server received** receipt confirms that recorded server outcome. A pending upload, conflict or rejected operation remains visibly unresolved; connectivity alone is not success.
5. Open **More** for account, device, notification and privacy controls. Camera access supports QR scanning and evidence photos; deny it to check the unavailable-camera guidance. Operational notifications are opt-in. Optional biometric unlock is enabled after fresh online password authentication; cancelling it must keep protected work locked. Online password sign-in remains available. Core navigation does not require enabling notifications or biometrics.
6. Test deletion last using the separate disposable account. Open **More → Privacy and account → Request account deletion**, enter the current password, optionally give a reason, and confirm. Accepted requests revoke account/device access and move to a limited privacy-status flow. **Request accepted is not completed erasure.** `[[OWNER: confirmed completion process/time, retained-data explanation and follow-up channel]]`.

Privacy: `[[OWNER: approved public privacy URL]]`. Support: `[[OWNER: monitored contact]]`. Deletion resource: `[[OWNER: public account-deletion URL]]`.

For a blocked scenario, contact the supplied review contact; do not use production customer accounts. Optional screen-reader users can cancel signature drawing and select another permitted evidence type; final role/workflow rules and device accessibility behavior must be verified before these notes are submitted.

## Türkçe inceleme notları — çalışma sayfası doldurulduktan sonra kullanın

Neryth CMMS, kurum tarafından davet edilen çalışanların bakım işlerini yürüttüğü mobil uygulamadır. Herkese açık mağaza sayfası çalışanların uygulamayı bulmasını sağlar; kullanım için mevcut kurum hesabı gerekir. Mobil uygulamada herkese açık kayıt, reklam veya satın alma akışı bulunmaz. Görülen işler ve kullanılabilen işlemler kurum ve tesis yetkilerine bağlıdır.

Mağazanın korumalı inceleme alanında paylaşılan örnek çalışma alanı ve teknisyen hesabıyla giriş yapın. İstenirse `[[OWNER: tesis adı]]` tesisini seçin. İnceleme için verilen kayıtlar örnek veridir.

1. İnternet bağlantısı açıkken çalışma alanı, kullanıcı bilgisi ve şifreyle giriş yapın. Ekrandaki kurum ve tesisi kontrol edin. **İşlerim** bölümünden `[[OWNER: atanmış örnek iş]]` kaydını açın.
2. Talimatları okuyun, kullanılabilir kontrol listesini doldurun ve `[[OWNER: örnek sayaç değeri ve birimi]]` girin. Değerleri çalışan elle girer; uygulama fiziksel sensörlerden ölçüm almaz.
3. Kanıt akışını denemek için verilen zararsız nesnenin fotoğrafını çekin, sistem belge seçicisinden örnek PDF'yi seçin veya deneme imzası çizin. Kontrol edip işe ekleyin. Çizilen imza bir bakım kaydıdır; biyometrik giriş ya da sertifikalı elektronik imza iddiası taşımaz.
4. Çevrimdışı deneme öncesinde internet açıkken giriş yapın ve çevrimdışı işlem yetkisi geçerli hesaba atanmış işi yükleyin. Bağlantıyı kesin, örnek işi düzenleyin ve cihaza kaydetme işlemini kullanın. Cihazdaki yerel/kalıcı kayıt, sunucunun kaydı aldığı anlamına **gelmez**. Uygulamayı yeniden açıp kaydı kontrol edin; bağlantıyı açın ve ekrandaki eşitleme işlemini izleyin. Yalnız sunucu alındısını gösteren durum bu sonucu doğrular. Bekleyen yükleme, çakışma veya reddedilen işlem ayrıca gösterilir; internetin gelmesi tek başına başarı değildir.
5. **Diğer** bölümünden hesap, cihaz, bildirim ve gizlilik ayarlarına ulaşın. Kamera QR okumak ve bakım fotoğrafı çekmek içindir; izni reddederek açıklamayı kontrol edebilirsiniz. İş bildirimleri isteğe bağlıdır. İsteğe bağlı biyometrik açma, internet açıkken güncel şifreyle giriş sonrasında etkinleştirilir; iptal edilirse korunan işler kilitli kalmalıdır. İnternet üzerinden şifreyle giriş seçeneği korunur. Bildirim veya biyometriyi açmadan temel gezinme kullanılabilir.
6. Hesap silme denemesini ayrı örnek hesapla en son yapın. **Diğer → Gizlilik ve hesap → Hesap silme talebi oluştur** yolunu izleyin, güncel şifreyi girin, isterseniz neden ekleyin ve onaylayın. Kabul edilen talep hesap/cihaz erişimini iptal eder ve sınırlı gizlilik durumu ekranına geçirir. **Talebin alınması, tüm verinin silindiği anlamına gelmez.** `[[OWNER: doğrulanmış tamamlanma süreci/süresi, saklanan verinin açıklaması ve takip kanalı]]`.

Gizlilik: `[[OWNER: onaylanmış herkese açık gizlilik URL'si]]`. Destek: `[[OWNER: izlenen iletişim kanalı]]`. Hesap silme sayfası: `[[OWNER: herkese açık hesap silme URL'si]]`.

Bir adım çalışmıyorsa verilen inceleme iletişim kanalını kullanın; gerçek müşteri hesaplarına geçmeyin. Ekran okuyucu kullanan kişi imza çizimini iptal edip iş akışının izin verdiği başka bir kanıt türünü seçebilir; notlar gönderilmeden önce bu davranış ve son ekrandaki menü adları cihazda kontrol edilmelidir.

## Draft store data inventory

These are proposed mappings from inspected source, not submitted answers. Unless a row says otherwise, the data is linked to the signed-in person/work record, not used for tracking, and processed for app functionality. Optional capture still requires disclosure when uploaded. The final binary, backend retention and providers decide the final answers. [Apple label definitions](https://developer.apple.com/app-store/app-privacy-details/), [Google Data Safety definitions](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

| Data and source flow | Apple label draft | Play Data Safety draft | Purpose / unresolved input |
|---|---|---|---|
| Name, account email/identifier and principal ID from sign-in/bootstrap | Name; Email Address; User ID | Personal info: Name, Email address, User IDs | Account/functionality/security. Confirm exact fields retained, including indirect partner use |
| Registered device ID, installation/public-key identity, OS/app metadata, push token | Device ID; review Other Diagnostic Data if technical signals are retained for diagnostics | Device or other IDs; Diagnostics only for confirmed diagnostic retention | Device authorization and operational push; provider inventory needed |
| Checklist answers, manual meters, time/comments and work changes | Other User Content | App activity: Other user-generated content / applicable work actions | Maintenance and audit; classify actual retained operation metadata separately from analytics |
| Camera evidence uploaded as JPEG | Photos or Videos | Photos and videos: Photos | Functionality; initiated by user, may be required by a configured work item |
| Selected PDF content, sanitized display name, type/size/hash | Other User Content | **Files and docs** | Exact PDF bytes are retained for upload; embedded author/content metadata is not promised to be removed |
| Drawn signature captured as canonical PNG and uploaded as evidence | Other User Content; confirm image-category mapping during final label review | Other user-generated content; reconcile file/image mapping with final form | Source treats this as work evidence, not identity matching. Do not claim biometric data collection solely because a signature can be drawn |
| Deletion request/reference, optional reason and privacy-status history | Other User Content; Customer Support only if support processing falls within scope | Personal info/User IDs plus applicable user content | Privacy-request handling; actual completion and retention need owner evidence |
| Server request IP, authorization/audit/security events | Final category/purpose undecided | Final category/purpose undecided | Reconcile edge/backend logging, retention, diagnostics and any IP-derived location; permission absence does not exclude inferred location |

Face ID/fingerprint templates are not accessed or uploaded by the inspected mobile code: the app invokes platform authentication and handles its result. Stored work signatures are separate image content. Ads, ad IDs, cross-app tracking and a mobile analytics/crash SDK are not evidenced by the current mobile package inventory; inspect final SDK manifests and retained server signals before answering “No.”

For Play, **shared = undecided** until the provider roles/contracts are reconciled. Service-provider processing has a specific exception; do not translate “no advertising” into “no sharing.” Likewise, mark a type optional only when all users can avoid that collection; required evidence workflows can change this answer. [Google disclosure rules](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

The current iOS manifest declares Name, Email Address, User ID, Device ID, Photos/Videos and Other User Content. It declares UserDefaults `CA92.1`, FileTimestamp `C617.1` and SystemBootTime `35F9.1`. These entries must match the archive and embedded SDK behavior. SQLCipher/AES-GCM/signature cryptography also requires an export-compliance determination; do not set an exemption flag by assumption. [Apple export compliance](https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance)

## Deletion readiness — material unresolved gate

The inspected backend creates `PSEUDONYMIZATION_PENDING`, checks the current password and tenant/device authority, revokes sessions/devices/push tokens, and issues limited status access. The UI can render pending, processing, completed and rejected states. Pending users can authenticate again for privacy-only access through `backend/src/services/mobileAuthService.ts:418`; that path does not restore maintenance access or complete deletion.

The narrow completion cross-check covered `backend/src`, `backend/scripts`, `backend/prisma` and repository `scripts`, using the Prisma model, physical table name, pending marker and account-deletion/pseudonymization terms. It found no production completion writer or delegation to an account-deletion worker. Specifically, `backend/src/services/jobQueue.ts:20` registers no account-deletion job; its `storage-deletion-reconcile` handler at line 186 drains object-storage cleanup only. `backend/src/services/storageDeletionOutboxService.ts:380` processes previously queued object keys and does not transition a mobile deletion request. `backend/src/workers/index.ts:53`, `backend/src/queues/index.ts` and API startup wiring register no mobile account-deletion executor. Fixture deletion in `backend/prisma/mobile-e2e-fixture.ts` and `user-testing-fixture.ts` is test cleanup, not fulfillment. This is a source-level absence finding; an external/manual process was not inspected or demonstrated. A UI `COMPLETED` branch does not prove an operating deletion service.

Before release, name the fulfillment owner/process, demonstrate a synthetic request completing across the account, content, providers and backups, explain justified exceptions, publish the completion timeframe, and verify a usable follow-up path after temporary status access expires. Do not require unnecessary phone/email steps when an in-app deletion requirement applies. Apple accepts a process that takes time when explained and confirmed, but deactivation alone is insufficient. [Apple deletion guidance](https://developer.apple.com/support/offering-account-deletion-in-your-app/)

The app is invite-only; if future mobile navigation links to web registration, reassess creation/deletion scope. Public B2B listing is not by itself the permanently private-app exemption. A required public deletion resource must be functional and prominent. [Google deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)

## HTTPS APK distribution — instructions only

1. Freeze and review one candidate. Record both source identity and the actual artifact version/build numbers; current EAS local auto-increment means source defaults alone are insufficient.
2. Before the first distribution, approve the app signing identity and secure backup/ownership plan. A website APK and a later Play-delivered APK need compatible signing identity for in-place updates. Play's upload key is not the distribution signing key. If using the same key across channels, plan Play App Signing enrollment accordingly. [Android signing](https://developer.android.com/studio/publish/app-signing)
3. Obtain the authorized **release** APK from `production-apk`; AAB is the Play bundle, not a directly installable download. Record package `com.neryth.cmms`, version name, monotonically increasing `versionCode`, minimum OS, ABIs, size and artifact SHA-256. [Expo APK format](https://docs.expo.dev/build-reference/apk/)
4. Inspect the retained APK with the available Android SDK tools. The commands below only inspect an already supplied file; replace the path locally. Compare their output to the approved release record, not to an untrusted adjacent text file.

```bash
NERYTH_RELEASE_APK='/absolute/path/to/retained-signed-release.apk'
shasum -a 256 "$NERYTH_RELEASE_APK"
apksigner verify --verbose --print-certs "$NERYTH_RELEASE_APK"
apkanalyzer manifest application-id "$NERYTH_RELEASE_APK"
apkanalyzer manifest version-name "$NERYTH_RELEASE_APK"
apkanalyzer manifest version-code "$NERYTH_RELEASE_APK"
apkanalyzer manifest min-sdk "$NERYTH_RELEASE_APK"
apkanalyzer manifest target-sdk "$NERYTH_RELEASE_APK"
apkanalyzer manifest debuggable "$NERYTH_RELEASE_APK"
zipalign -c -P 16 -v 4 "$NERYTH_RELEASE_APK"
```

5. Require the approved certificate SHA-256, non-debuggable manifest, secure network policy, absence of fixture/development controls, and expected permissions. ZIP alignment alone does not prove every native ELF library or runtime works with 16 KB pages; inspect libraries and run the device/emulator compatibility case. [16 KB verification](https://developer.android.com/guide/practices/page-sizes)
6. Prepare an owner-controlled HTTPS download page with version, release date, size, minimum OS, SHA-256 and certificate fingerprint, plus concise install/update instructions. Publication is a separate owner action. A checksum identifies bytes; the protected signing identity and approved release record provide trust.
7. Validate fresh install and in-place upgrade on physical Android with pending offline work. Never advise uninstalling, clearing app data or disabling device security to fix an update. Have users authorize installation from the chosen source only when the OS asks, then revoke that source permission if desired. Explain that this channel requires explicit APK updates; OTA updates are disabled in source.
8. Keep a withdrawal/forward-fix plan and retain prior evidence. Do not promise a downgrade: versionCode/signature/database rules may prevent it. Recheck Android developer-verification coverage for launch countries; current initial deadline is 30 September 2026 for participating stores in Brazil, Indonesia, Singapore and Thailand, with wider rollout planned later. [Android verification](https://developer.android.com/developer-verification)

## Final owner inputs

| Owner decision / evidence | State |
|---|---|
| Reviewer worksheet, contact and final screenshots from synthetic data | OPEN |
| Apple membership, identifiers, signing/APNs; EAS and FCM commissioning | OPEN |
| Signed IPA/APK/AAB manifests, hashes, signatures, SDK privacy and 16 KB reports | OPEN |
| Deletion fulfillment, legal retention bases/timeframes, provider countries and contacts | OPEN |
| Photo/PDF/signature category and required/optional/sharing answers | OPEN |
| Final age rating, export compliance, distribution countries and applicable trader details | OPEN |
| Phone before tablet; physical biometric/airplane/permission/accessibility/provider evidence | OPEN |
| Google account type/test obligations; applicable pilot and reviewer results | OPEN |

Apple currently requires Xcode 26+ with an iOS 26 SDK for uploads; this does not change the app's minimum iOS 16.4 setting. Google currently requires API 36 for new phone apps/updates; source targets 36. For personal Play accounts created after 13 November 2023, the closed-test requirement is at least 12 continuously opted-in testers for 14 days before applying for production access. [Apple SDK requirements](https://developer.apple.com/news/upcoming-requirements/), [Google target API](https://developer.android.com/google/play/requirements/target-sdk), [Google personal-account testing](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en-GB)

## Inspected source map

Source root: `/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source`. Reconcile these files again after redesign and before binding a signed candidate.

| Files relative to source root | Evidence |
|---|---|
| `mobile/app.json`, `mobile/app.config.js`, `mobile/eas.json`, `mobile/scripts/verify-release-config.cjs` | Configuration and distribution commissioning |
| `mobile/src/components/MobileSignIn.tsx`, `mobile/src/components/MorePanel.tsx`, `mobile/src/components/WorkExecutionRunner.tsx` | Reviewer navigation, forms, settings and evidence actions |
| `mobile/src/evidence/native.ts`, `document.ts`, `pdf.ts`, `signature.ts` in the same directory | JPEG/PDF/signature processing; exact PDF metadata boundary |
| `mobile/src/runtime/composition.ts`, `mobile/src/security/biometricVault.ts`, `mobile/src/delivery/notifications.ts` | Authorization, encrypted work, biometric results and direct APNs/FCM registration |
| `mobile/src/components/AccountPrivacyControls.tsx`, `PrivacyStatusCard.tsx` in the same directory; `backend/src/services/mobileDeletionService.ts`, `backend/src/services/mobileAuthService.ts` | Deletion request, status and privacy-only reauthentication; fulfillment boundary |
| `backend/src/services/jobQueue.ts`, `backend/src/services/storageDeletionOutboxService.ts`, `backend/src/workers/index.ts`, `backend/src/queues/index.ts`, `backend/src/index.ts` | Narrow scheduled-job/worker cross-check; storage cleanup is not account deletion |
| `mobile/src/i18n/locales/en.json`, `tr.json` in the same directory | Actual EN/TR labels and receipt descriptions |
| `docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy`, `google-data-safety-draft.json` in the same directory | Existing drafts; old Play inventory omits Files and docs and needs V2 reconciliation |

Draft verification: source/official guidance inspection and document/link review only. No credentials, signing keys, provider responses or production personal data are included.
