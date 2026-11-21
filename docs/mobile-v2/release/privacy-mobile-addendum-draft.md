# Neryth CMMS — mobile privacy addendum draft / mobil gizlilik eki taslağı

Prepared: 2026-09-05. **OWNER REVIEW DRAFT — NOT PUBLISHED; NOT A LEGAL CERTIFICATION.**

This is proposed EN/TR copy for an owner-reviewed mobile supplement to the [existing Neryth privacy notice](https://neryth.com/en/privacy/), reachable on 2026-09-05. Fill every `[[OWNER: ...]]` field and reconcile the final signed app, operating backend and providers before publication. Source claims below describe intended behavior evidenced in code; they are not physical-device, deletion-completion or provider-delivery attestations. The separate [store review packet](store-review-packet-draft.md) contains disclosure mappings and review steps.

## English publication-copy draft

### Mobile scope and responsibility

This supplement describes Neryth CMMS on iOS and Android. Effective date/version: `[[OWNER: approved publication date and version]]`. It accompanies the main Neryth privacy notice. The service operator and contact are `[[OWNER: confirm the operator identity and privacy contact against the main notice]]`.

Your organization controls the maintenance information entered into its workspace and determines your role, assigned facilities and permitted tasks. Neryth processes that information to provide the service under the applicable agreement. Account administration and service security are handled as explained in the main notice. The mobile app is for existing organization members; downloading it does not provide access to another organization's work.

### Information used by the mobile app

We use your workspace sign-in information, account identity, role, facility assignments and registered device information to verify access and display permitted work. Authentication uses protected session information; do not include passwords or access tokens in a support request.

When you perform work, the app handles your checklist answers, manually entered meter readings, time records, comments and other submitted maintenance changes. Depending on the permitted workflow, you can attach a camera photo, a selected PDF, or a signature drawn on the screen. These attachments and their type, size, integrity information and applicable document name are associated with the work record and your account.

The camera photo flow re-encodes images and checks for unwanted image metadata. The signature flow stores a cleaned image of the drawing. **The PDF flow preserves the selected file's exact bytes; it does not promise to remove author details or personal information embedded in the PDF.** Check a document's content before selecting it. The app selects PDFs through the system document picker; it does not need access to all documents or your entire photo library. Your selected file provider may make its own copy available according to that provider's settings.

The drawn signature is a maintenance attachment. This feature does not perform biometric identity matching or claim to provide a certified electronic signature.

### Device storage, connection and synchronization

The app is designed to protect its local work database with encryption and to keep evidence in encrypted app-owned storage. Keys and session credentials use platform-protected storage as applicable. The protected vault/evidence directories are configured for exclusion from device backup; this does not describe deletion from server backups.

Authorized work may be retained on the device when the connection is unavailable. Offline actions depend on the account, device, facility and validity of the offline authorization. A record described as saved on this device has not necessarily reached the server. A server-received state is shown only after the corresponding server confirmation. Uploads, conflicts and failed operations may need attention after reconnection; automatic background delivery is not guaranteed.

Unsynchronized work can exist only on that device. Losing the device, uninstalling the app or clearing its data can make that work unrecoverable. Access revocation, sign-out and account deletion can restrict access to retained local information; they do not promise immediate physical erasure of every encrypted file or remote copy. `[[OWNER: specify verified local retention/cleanup rules and treatment of pending work after these events]]`.

### Permissions and notifications

Camera permission is used for authorized equipment QR scanning and maintenance evidence. Refusing it prevents those camera actions; where the task permits, other evidence or manual lookup may be available. Microphone, location, contacts, advertising-ID access and broad media/storage permissions are blocked in the current mobile configuration.

Optional biometric unlock uses the device's authentication service after online password sign-in. Neryth's inspected code receives the authentication outcome, not your fingerprint or Face ID template. Cancelling or failing authentication keeps protected work locked. Online password authentication remains a separate path.

If you enable operational notifications, a device push token is registered to route notifications through Apple's APNs or Google's FCM. Notification payloads are designed to carry routing identifiers, not maintenance titles, photos or comments. Opening a notification rechecks access before opening the associated work. System notification settings remain available to you.

### Recipients, locations and purposes

Maintenance information is sent to Neryth's authorized service for work execution, synchronization, access control, integrity checks and audit. Authorized people in your organization can access records according to their role and facility permissions. Operational notifications involve APNs/FCM when enabled. Hosting, private storage, attachment scanning and security operations may require service providers.

`[[OWNER: identify the actual mobile processors, their roles, processing countries, transfer safeguards and the maintained subprocessor-list URL]]`.

The inspected mobile package contains no advertising or cross-app tracking feature. Server/edge security and audit records, including request IP addresses, require separate retention and purpose review; this statement does not mean the service produces no logs. `[[OWNER: confirm retained mobile diagnostics/security signals, purposes and any additional SDK behavior in the signed build]]`.

### Account deletion, retention and requests

In the current interface, go to **More → Privacy and account → Request account deletion**, enter your current password and confirm while online. You may give a reason, but a reason is not required. An accepted request revokes account/device access and provides limited privacy-status access. A received or pending request is not confirmation that all account information, attachments and copies have been deleted.

Deletion process and expected completion time: `[[OWNER: explain verified fulfillment, status follow-up after temporary access expires, and completion confirmation]]`. Public deletion page: `[[OWNER: working HTTPS resource naming Neryth CMMS, usable without reinstalling the app]]`.

Some organization records may need to be retained for a specified lawful purpose. `[[OWNER: identify each retained category, justification, retention period or objective criteria, provider cleanup and backup-expiry handling]]`. Pseudonymization reduces direct identification but is not the same as irreversible anonymization. We do not describe pseudonymized records as anonymous merely because a displayed name is changed.

For privacy questions or to exercise applicable rights, use `[[OWNER: monitored privacy contact]]`. We may need to verify identity and, for organization-owned content, coordinate with the organization responsible for that workspace. This supplement does not remove any applicable statutory right.

## Türkçe yayımlanacak metin taslağı

### Mobil kapsam ve sorumluluk

Bu ek, Neryth CMMS'in iOS ve Android uygulamalarını açıklar. Yürürlük tarihi/sürüm: `[[OWNER: onaylanmış yayın tarihi ve sürüm]]`. Ana Neryth gizlilik bildirimiyle birlikte okunur. Hizmet işletmecisi ve iletişim bilgileri: `[[OWNER: ana bildirimdeki işletmeci kimliğini ve gizlilik iletişim kanalını doğrulayın]]`.

Kurumunuz kendi çalışma alanına girilen bakım bilgilerinin kullanımını; rolünüzü, atanmış tesislerinizi ve yapabileceğiniz işlemleri belirler. Neryth bu bilgileri ilgili sözleşme kapsamında hizmeti sunmak için işler. Hesap yönetimi ve hizmet güvenliği ana bildirimde açıklanan esaslara tabidir. Mobil uygulama mevcut kurum üyeleri içindir; uygulamayı indirmek başka bir kurumun işlerine erişim sağlamaz.

### Mobil uygulamanın kullandığı bilgiler

Yetkinizi doğrulamak ve izin verilen işleri göstermek için çalışma alanı giriş bilgilerinizi, hesap kimliğinizi, rolünüzü, tesis atamalarınızı ve kayıtlı cihaz bilgilerinizi kullanırız. Kimlik doğrulamada korunan oturum bilgileri kullanılır; destek talebine şifre veya erişim anahtarı eklemeyin.

İş yaparken doldurduğunuz kontrol listeleri, elle girdiğiniz sayaç değerleri, süre kayıtları, yorumlar ve diğer bakım değişiklikleri işlenir. İzin verilen iş akışına göre kamerayla çekilen fotoğraf, seçilen PDF veya ekrana çizilen imza ekleyebilirsiniz. Ekler ve bunların türü, boyutu, bütünlük bilgileri ile ilgili belge adı iş kaydı ve hesabınızla ilişkilendirilir.

Fotoğraf akışı görüntüyü yeniden kodlar ve istenmeyen görüntü üst verilerini kontrol eder. İmza akışı çizimin temizlenmiş görüntüsünü saklar. **PDF akışı seçilen dosyanın baytlarını aynen korur; PDF içindeki yazar bilgisini veya kişisel verileri temizlediğini taahhüt etmez.** Belgeyi seçmeden önce içeriğini kontrol edin. PDF'ler sistem belge seçicisinden alınır; tüm belgelerinize veya bütün fotoğraf arşivinize erişmek gerekmez. Seçtiğiniz dosya sağlayıcısı kendi ayarlarına göre bir kopyayı erişime açabilir.

Çizilen imza bir bakım ekidir. Bu özellik biyometrik kimlik eşleştirmesi yapmaz ve sertifikalı elektronik imza sunduğunu iddia etmez.

### Cihazda saklama, bağlantı ve eşitleme

Uygulama, yerel iş veritabanını şifrelemeyle korumak ve kanıtları uygulamaya ait şifreli depolamada tutmak üzere tasarlanmıştır. Anahtarlar ve oturum bilgileri gerektiğinde platformun korumalı depolamasını kullanır. Korunan yerel veri ve kanıt dizinleri cihaz yedeğinden hariç tutulacak şekilde yapılandırılmıştır; bu, sunucu yedeklerinden silinme anlamına gelmez.

Yetkili olduğunuz işler bağlantı yokken cihazda kalabilir. Çevrimdışı işlemler hesap, cihaz, tesis ve çevrimdışı yetkinin geçerliliğine bağlıdır. Cihaza kaydedildiği belirtilen kayıt sunucuya ulaşmış olmayabilir. Sunucu alındısı ancak ilgili sunucu doğrulamasından sonra gösterilir. Bağlantı geldiğinde yükleme, çakışma veya başarısız işlem için müdahale gerekebilir; arka planda otomatik teslim garanti edilmez.

Henüz eşitlenmemiş iş yalnızca o cihazda bulunabilir. Cihazın kaybolması, uygulamanın kaldırılması veya uygulama verisinin temizlenmesi bu işi kurtarılamaz hale getirebilir. Yetki iptali, çıkış veya hesap silme işlemleri tutulan yerel bilgiye erişimi sınırlayabilir; her şifreli dosyanın veya uzak kopyanın anında fiziksel olarak silineceği anlamına gelmez. `[[OWNER: doğrulanmış yerel saklama/temizleme kurallarını ve bu olaylardan sonra bekleyen işlerin durumunu yazın]]`.

### İzinler ve bildirimler

Kamera izni, yetkili ekipman QR kodlarını okumak ve bakım kanıtı çekmek için kullanılır. İzni reddederseniz kameraya bağlı işlemler yapılamaz; işin izin verdiği durumda başka kanıt veya elle arama seçenekleri bulunabilir. Mevcut mobil yapılandırma mikrofon, konum, kişiler, reklam kimliği ve geniş medya/depolama izinlerini engeller.

İsteğe bağlı biyometrik açma, internet üzerinden şifreyle giriş sonrasında cihazın kimlik doğrulama hizmetini kullanır. İncelenen Neryth kodu parmak izi veya Face ID şablonunu değil doğrulama sonucunu alır. Doğrulama iptal edilir veya başarısız olursa korunan işler kilitli kalır. İnternet üzerinden şifreyle giriş ayrı bir seçenektir.

İş bildirimlerini açarsanız, bildirimleri Apple APNs veya Google FCM üzerinden yönlendirmek için cihaz bildirim belirteci kaydedilir. Bildirim yükleri bakım başlığı, fotoğraf veya yorum yerine yönlendirme kimlikleri taşıyacak şekilde tasarlanmıştır. Bildirimden işe geçerken erişim yetkisi yeniden kontrol edilir. Sistem bildirim ayarlarını kullanabilirsiniz.

### Alıcılar, konumlar ve amaçlar

Bakım bilgileri işin yürütülmesi, eşitleme, yetki kontrolü, bütünlük denetimi ve kayıt takibi için Neryth'in yetkili hizmetine iletilir. Kurumunuzdaki yetkili kişiler, rol ve tesis izinlerine göre kayıtlara erişebilir. Etkinleştirdiğiniz iş bildirimlerinde APNs/FCM kullanılır. Barındırma, özel depolama, ek taraması ve güvenlik işlemlerinde hizmet sağlayıcılar gerekebilir.

`[[OWNER: fiili mobil hizmet sağlayıcılarını, rollerini, işleme ülkelerini, aktarım güvencelerini ve güncel alt işleyen listesi bağlantısını belirtin]]`.

İncelenen mobil pakette reklam veya uygulamalar arası takip özelliği bulunmaz. İstek IP adresleri dahil sunucu/ağ güvenlik ve denetim kayıtlarının saklama süresi ve amacı ayrıca değerlendirilmelidir; bu açıklama hizmette hiç günlük tutulmadığı anlamına gelmez. `[[OWNER: tutulan mobil tanılama/güvenlik bilgilerini, amaçlarını ve imzalı paketteki ek SDK davranışlarını doğrulayın]]`.

### Hesap silme, saklama ve talepler

Mevcut arayüzde **Diğer → Gizlilik ve hesap → Hesap silme talebi oluştur** yolunu izleyin, internet bağlantısı açıkken güncel şifrenizi girip onaylayın. İsterseniz neden belirtebilirsiniz; neden belirtmek zorunlu değildir. Kabul edilen talep hesap/cihaz erişimini iptal eder ve sınırlı gizlilik durumu erişimi sağlar. Talebin alınmış veya bekliyor olması, bütün hesap bilgilerinin, eklerin ve kopyaların silindiğinin doğrulaması değildir.

Silme süreci ve beklenen tamamlanma süresi: `[[OWNER: doğrulanmış tamamlama sürecini, geçici durum erişimi bittikten sonraki takibi ve tamamlanma bildirimini açıklayın]]`. Herkese açık hesap silme sayfası: `[[OWNER: Neryth CMMS adını içeren ve uygulamayı yeniden kurmadan kullanılabilen çalışan HTTPS sayfası]]`.

Bazı kurum kayıtlarının belirli bir hukuka uygun amaçla tutulması gerekebilir. `[[OWNER: tutulan her veri kategorisini, gerekçesini, saklama süresini veya nesnel ölçütlerini, sağlayıcı temizliğini ve yedeklerin sona erme sürecini açıklayın]]`. Takma adlandırma doğrudan kimlik bağlantısını azaltır; geri döndürülemez anonimleştirmeyle aynı değildir. Görünen ad değişti diye takma adlandırılmış kayıtları anonim olarak tanımlamayız.

Gizlilik soruları ve uygulanabilir hak talepleri için `[[OWNER: izlenen gizlilik iletişim kanalı]]` adresini kullanın. Kimliğinizi doğrulamamız ve kuruma ait içerik için çalışma alanından sorumlu kurumla koordinasyon kurmamız gerekebilir. Bu ek, uygulanabilir kanuni hakları ortadan kaldırmaz.

## Owner decisions before either language is published

| Required decision/evidence | Why it remains open |
|---|---|
| Operator, contact, effective date and relationship to main notice | Existing main notice is live; owner must approve updated identity/copy |
| Per-category retention and justified exceptions | No invented number or blanket contractual retention claim is supplied |
| Deletion fulfillment, provider cleanup, completion confirmation and expired-status follow-up | Source proves request/revocation/status; a working completion process was not established |
| Public mobile deletion resource | Existing general rights/contact text does not demonstrate the proposed direct resource |
| Actual mobile processors, locations, transfers and logging | APNs/FCM routing is in source; provisioned provider details and contracts are not supplied |
| Effective native permission/backup behavior and signed SDK inventory | Source configuration and encryption design are not device/artifact evidence |
| TR terminology alignment | Resolved in source: `field.more.deletionWarning` uses “kimlik bilgileriniz yerine ayrı bir tanımlayıcı kullanılarak”, avoiding an anonymity claim. The pending-request explanation in all eleven locales now states that the request was received and data deletion is not complete. Fulfillment and retention decisions remain open; this copy correction does not establish completed deletion. |
| Final navigation labels and accessibility | Redesign is concurrent; recheck the reviewer and privacy paths on the exact candidate |

## Source and policy traceability

Source root: `/Users/kaantufan/Developer/neryth-mobile-v2-recovery-20260905/source`.

- Sign-in/scope: `mobile/src/components/MobileSignIn.tsx`, `mobile/src/runtime/composition.ts`.
- Evidence: `mobile/src/evidence/native.ts`, `mobile/src/evidence/document.ts`, `mobile/src/evidence/pdf.ts`, `mobile/src/evidence/signature.ts`. `pdf.ts` explicitly records `PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM`.
- Local protection and permissions: `mobile/app.json`, `mobile/plugins/withNerythVaultBackupExclusion.cjs`, `mobile/src/security/secureStore.ts`, `mobile/src/security/biometricVault.ts`.
- Push: `mobile/src/delivery/notifications.ts`; direct native token registration targets APNs/FCM.
- Privacy controls/status: `mobile/src/components/MorePanel.tsx`, `mobile/src/components/AccountPrivacyControls.tsx`, `mobile/src/components/PrivacyStatusCard.tsx`, `backend/src/services/mobileDeletionService.ts`. `backend/src/services/mobileAuthService.ts:418` permits pending users to reauthenticate for privacy-only status. The separate store packet records the narrow worker/job cross-check that found no demonstrated completion executor.
- Translation comparison: `mobile/src/i18n/locales/en.json`, `mobile/src/i18n/locales/tr.json`.

Account deletion must be explained as a real completion process, with necessary exceptions and timing, rather than merely disabling access. [Apple deletion guidance](https://developer.apple.com/support/offering-account-deletion-in-your-app/), [Google deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)

Store disclosures must reconcile actual collection, linked data and third-party behavior; selected files/documents are a distinct Play category. [Apple App Privacy](https://developer.apple.com/app-store/app-privacy-details/), [Google Data Safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

This drafting task performed no publication, provider provisioning, data deletion, signing or remote mutation. No retention period, processor contract, credential or completion result has been invented.
