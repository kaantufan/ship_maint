# Neryth Mobile V2 — 05-09 Durum Raporu

**Rapor tarihi:** 2026-09-05  
**Kapsam:** İzole Mobile V2 integration worktree ve ona ait native E2E kanıtları  
**Karar:** Kaynak/runtime tarafı `PASS`; native telefon ve store sınırları tamamlanmadığı için genel release `NO-GO`.

## 1. Değişmez kimlik ve çalışma alanı

İncelenen izole worktree:

`/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826`

- Branch: `codex/mobile-v2-integration-20260826`
- HEAD: `92b74f3a9baa13034fe39d329e95ec0bb539e6e6`
- Tree: `b76d981d59e60c5d5875ede7491dfab18a4dd23b`
- Son commit: `fix(mobile-e2e): bound Android release ABI build`
- Son commit diff SHA-256: `94f67ebda2f83dbf8b3d4f9d702ec1dc357bae5ce9e14818929e2a8084291f2c`
- 4aa6bb0… → HEAD 13 dosyalık diff SHA-256, iki ölçümde de: `322be413579feae913be3ded4af15a65ad9f0dc775505e3f5f77a337842b673e`
- Worktree temiz; staged veya yeni uncommitted değişiklik yok.
- `mobile/android`, `mobile/ios` ve `mobile/dist` generated ağaçları yok.
- Ana checkout’taki bağımsız dirty dosyalara dokunulmadı.

## 2. Kesin durum matrisi

| Alan | Durum | Kesin kanıt / yorum |
|---|---|---|
| Session credential coordinator | `GEÇTİ` | Epoch/fence/owner/readback, stale cleanup ve race testleri |
| Runtime authorization ve logout fence | `GEÇTİ` | 401/403, scope, facility switch, lock/unlock ve reconnect fail-closed testleri |
| C0/I1/M1 runtime regressions | `GEÇTİ` | Focused hedef setleri ve tam kernel suite |
| Multi-tenant/facility/device isolation | `GEÇTİ` | Contract, kernel ve backend verification kanıtları |
| Android Fabric transition mitigation | `GEÇTİ` | Android native-stack animation kapalı, iOS default korunuyor |
| E2E receipt/source integrity | `GEÇTİ` | Index-bound source inventory ve exact tree doğrulaması |
| Static build/type/lint | `GEÇTİ` | Exact Node 22.13.1 ile tüm kapılar yeşil |
| Security review | `GEÇTİ` | Latest HEAD bounded review: 0 reportable finding |
| Android phone native run | `GEÇMEDİ / ORTAM BLOKAJI` | P0 geçti, P1 account flow başarısız; ek denemeler Gradle/host aşamasında durdu |
| iOS phone native run | `GEÇMEDİ / ORTAM BLOKAJI` | Xcode SwiftPM `git describe` beklemesi ve kontrollü kesinti; PASS receipt yok |
| Tablet native run | `TEKRARLANMALI` | Phone-first kuralı nedeniyle başlatılmadı |
| Physical device / biometric / airplane / store | `GEÇMEDİ` | Harici kanıt bulunmuyor |
| Genel release | `NO-GO` | Native phone ve harici release kanıtları eksik |

## 3. Yapılan işler

### 3.1 Runtime ve güvenlik

Ana runtime dosyaları:

- [`session.ts`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/src/runtime/session.ts)
- [`session.test.ts`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/tests/kernel/session.test.ts)
- [`composition.ts`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/src/runtime/composition.ts)
- [`runtime-composition.test.ts`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/tests/kernel/runtime-composition.test.ts)

Tamamlanan güvenlik davranışları:

- Runtime başına tek paylaşılan `ActiveRefreshCredentialCoordinator`.
- Senkron `fence()` ve invocation-time epoch capture.
- SecureStore için exact set/readback/remove sözleşmesi.
- Owner/store/key/epoch eşleşmesi olmadan mutation reddi.
- Stale flight cleanup ve redacted pending-flight takibi.
- 401, 403 ve `AUTHORIZATION`/`SCOPE` geçişlerinde fail-closed davranış.
- Fence/barrier tamamlanmadan `STALE_AUTHORIZATION` yayınlanmaması.
- Signer, auth ve sync engine’ın güvenlik geçişinde temizlenmesi.
- Facility switch, lock/unlock, background/foreground ve reconnect sırasında authority resurrection engeli.
- `deliveryAccessToken` için generation, vault/session/bootstrap, latch ve READY/auth TOCTOU guard’ları.
- Retained exact facility cache için `STALE`; cache yoksa `UNAVAILABLE` sınıflandırması.
- No-facility recovery için dar, exact-state carve-out.
- Normal `ERROR` retry akışının korunması.
- Raw token, raw cause ve hassas credential loglarının engellenmesi.

### 3.2 Native E2E ve build sınırı

Değişen akışlar:

- [`01-offline-submit.yaml`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/e2e/maestro/01-offline-submit.yaml)
- [`04-account-read-only-privacy.yaml`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/e2e/maestro/04-account-read-only-privacy.yaml)
- [`05-multi-work-facility.yaml`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/e2e/maestro/05-multi-work-facility.yaml)
- [`06a-multipart-checkpoint.yaml`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/e2e/maestro/06a-multipart-checkpoint.yaml)
- [`07-supervisor-approval.yaml`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/e2e/maestro/07-supervisor-approval.yaml)
- [`08-device-deep-link-push.yaml`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/mobile/e2e/maestro/08-device-deep-link-push.yaml)

Uygulananlar:

- Android credential input için `setClipboard` + `pasteText` yolu.
- Paste sonrası keyboard dismissal ve viewport stabilizasyonu.
- Android RN 0.86/Fabric native-stack transition’larının kapatılması; iOS transition’larının korunması.
- [`evidence-receipt.mjs`](/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826/scripts/mobile-e2e/evidence-receipt.mjs) içinde validated index üzerinden source inventory.
- Android release Gradle build’in `arm64-v8a` ABI’ye bağlanması.
- Runner safety/contract testlerinin yeni sınırları zorunlu kılması.

## 4. Test ve kalite sonuçları

Exact `/opt/neryth/owner-mac-recovery/toolchains/v1/bin/node` — Node `22.13.1`:

| Kapı | Sonuç |
|---|---:|
| Shared build | `PASS` |
| Mobile typecheck | `PASS` |
| Mobile ESLint | `PASS` |
| Unit tests | `6/6 PASS` |
| Component tests | `24 suite / 314 PASS` |
| Kernel tests | `34 suite / 1213 PASS` |
| Contract tests | `148/148 PASS` |
| E2E script matrix | `245/245 PASS` |
| Asset verification | `PASS` |
| Production E2E boundary | `PASS` |
| Android-only production export | `PASS` |
| `git diff --check` | `PASS` |

Kernel test wrapper’ı assertion’lar tamamlandıktan sonra açık async handle nedeniyle kapanmayı bekledi. Aynı suite doğrudan `jest --runInBand tests/kernel --forceExit` ile `34/34 suite`, `1213/1213 test`, exit `0` verdi. Bu test içeriği failure’ı değil, test process lifecycle uyarısıdır.

All-platform Expo export, native-only pakette `react-native-web` bulunmadığı için başarısız oldu; Android-only export başarıyla tamamlandı ve generated output temizlendi. Web export ürün kapsamındaysa ayrıca ele alınmalıdır.

## 5. Native kanıtların kesin sonucu

### Android phone

[Android account receipt](/private/tmp/neryth-mobile-e2e-reports/92b74f3a9baa13034fe39d329e95ec0bb539e6e6/f9e978c6df247185494c0d1a2b3a8507/receipt.json)

- P0 offline submit: `PASS`
- P0 durable relaunch: `PASS`
- P0 reconnect: `PASS`
- Backend account/privacy verification: `PASS`
- P1 account/privacy Maestro flow: `FAILED`
- UI hatası: read-only sign-out sonrası `sign-in-identifier` bulunamadı.
- HTTP 401 yok; uygulama crash’i kanıtlanmadı.
- Crash attribution: `AMBIGUOUS / PID_LIFECYCLE_UNBOUND`.
- Fixture cleanup ve verify-zero: `PASS`.

[Android Gradle receipt](/private/tmp/neryth-mobile-e2e-reports/92b74f3a9baa13034fe39d329e95ec0bb539e6e6/0ae9b5de98dc5a456d823d667dda584c/receipt.json)

- Maestro başlamadan Gradle daemon `DaemonDisappearedException` verdi.
- ADB başlatılmadan durdu.
- Cleanup `PASS`.

Bu sonuçlar kaynak/runtime regression’ı olarak değil, native flow/runtime-boundary ve host/toolchain blokajı olarak sınıflandırıldı. Otomatik retry veya speculative selector patch uygulanmadı.

### iOS phone

[iOS interrupted receipt](/private/tmp/neryth-mobile-e2e-reports/92b74f3a9baa13034fe39d329e95ec0bb539e6e6/aeb3eed1214b324d0f1ad475be8e52d4/receipt.json)

- Simulator oluşturuldu ve cleanup ile silindi.
- İlk koşu kontrollü olarak kesildi.
- İkinci koşuda Xcode SwiftPM manifest aşamasında `git describe --exact-match --tags` 13 dakikadan fazla ilerlemedi.
- Native phone için `DEVELOPMENT_BUILD_PASS` receipt yok.

### Tablet ve gerçek cihaz

Phone-first kuralı nedeniyle tablet koşuları başlatılmadı. Fiziksel cihaz, biometric, airplane-mode, APNs/FCM, VoiceOver/TalkBack ve store kanıtları henüz yok.

## 6. Security sonucu

Latest HEAD için bounded security review:

- İnceleme aralığı: `4aa6bb0…92b74f3`
- 13 dosya
- Diff SHA-256 iki kez aynı: `322be413579feae913be3ded4af15a65ad9f0dc775505e3f5f77a337842b673e`
- Reportable finding: `0`
- Critical/High/Medium/Low: `0`
- Security `NO-GO`: yok
- Focused security checks: `162/162 PASS`

Sealed formal scan artifact: [security report](/private/var/folders/d9/0g3636pj6wg3ttjg31qwvxbm0000gn/T/codex-security-scans-aNiGj0/mobile-v2-integration-20260826/517ea7f3ae59caa9a66fcd1e7daf17331d346f52_20260902T134900Z_jfe8tst5/report.md)

Security review’un non-blocking önerisi: paste işleminden hemen sonra fixed sentinel ile clipboard overwrite edip bunu contract testinde doğrulamak. Bu öneri mevcut release kararını değiştirmiyor; native baseline alındıktan sonra uygulanmalı.

## 7. Kesin geçmeyen ve tekrar edilmesi gerekenler

### Kesin geçmedi

1. Android phone P1 account/privacy native flow.
2. Android phone için temiz, eksiksiz native development receipt.
3. iOS phone native development receipt.
4. Android/iOS tablet akışları.
5. Fiziksel cihaz kanıtı.
6. Biometric ve airplane-mode kanıtı.
7. Signed AAB/IPA ve store-release kanıtı.

### Tekrar edilmesi gerekenler

1. Kaynak aynı SHA’da sabitlenmiş temiz host’ta Android phone native run.
2. Android Gradle daemon failure için kaynak/disk/daemon izolasyonu.
3. Account flow tekrar ederse `logout` öncesi/sonrası UI hierarchy, route, runtime lifecycle ve app PID kanıtı.
4. Xcode SwiftPM cache/Git metadata’sı izole edilmiş temiz host’ta iOS phone run.
5. Phone `PASS` sonrasında Android ve iOS tablet run’ları.
6. Native phone/tablet geçtikten sonra fiziksel cihaz ve store release gates.

## 8. Kalan uygulama planı

### Faz 1 — SHA freeze

Durum: `TAMAMLANDI`

- `92b74f3a9baa13034fe39d329e95ec0bb539e6e6` korunacak.
- Yeni speculative runtime değişikliği yapılmayacak.
- Mevcut generated-tree temizliği korunacak.

### Faz 2 — Android phone recovery

Durum: `BLOKE`

- Sağlıklı emulator ve boş disk/daemon ortamı hazırlanacak.
- Aynı exact SHA ile yalnız phone çalıştırılacak.
- Gradle yine düşerse host/toolchain failure olarak ayrı receipt tutulacak.
- Account flow yine düşerse pre-teardown UI/runtime/PID instrumentation yapılacak.
- Phone tüm P0/P1 aşamalarını geçmeden tablet çalıştırılmayacak.

Çıkış kriteri: native Android phone receipt `PASS`, source/tree exact, tüm stage’ler ve cleanup `PASS`.

### Faz 3 — iOS phone recovery

Durum: `BLOKE`

- CoreSimulator ve SwiftPM cache’i izole edilecek.
- Concurrent Git okuyucuları olmayan host kullanılacak.
- Phone receipt `PASS` alınmadan iOS tablet çalıştırılmayacak.

### Faz 4 — Opsiyonel clipboard hardening

Durum: `P2`

- Paste sonrası fixed sentinel yazılacak.
- Contract testi sentinel’ı zorunlu kılacak.
- Script, contract, typecheck, lint ve security kapıları yeniden çalıştırılacak.

### Faz 5 — Fiziksel ve store release

Durum: `BEKLENİYOR`

- Fiziksel Android/iOS cihaz.
- Biometric, airplane-mode, camera/permission.
- VoiceOver/TalkBack.
- APNs/FCM device delivery.
- Signed AAB/IPA.
- Effective manifest/network security.
- Store privacy ve release kontrolleri.

### Faz 6 — Final immutable release packet

Durum: `BEKLENİYOR`

Packet; commit, tree, diff digest, source inventory, Android/iOS phone receipts, tablet receipts, physical-device kanıtı, biometric/airplane/store kanıtı, cleanup kayıtları ve security sonucunu içermeli. Bu paket onaylanmadan deploy/store mutation yapılmamalı.

## Son karar

Kod ve güvenlik tarafında release adayı hazırdır. Native phone ve harici cihaz/store kanıtları olmadığı için bugün üretim veya store release onayı verilmemelidir. En doğru sonraki adım, aynı immutable SHA ile temiz Android phone ve izole iOS phone tekrarlarını almaktır.
