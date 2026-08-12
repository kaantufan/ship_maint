# Phase G — Mobile runtime/build/store boundary (Task 22–24)

**Tarih:** 2026-08-12
**Kapsam:** Yalnızca mevcut mobile package/source/test sözleşmelerinin statik ve lokal doğrulaması. Mobile worktree salt-okunur tutuldu; product source, EAS, store hesapları, imzalama materyali ve cihaz/simülatör durumu değiştirilmedi.

## Karar

**PARTIAL_STATIC_ONLY / RELEASE BLOCKED.** Kaynak, asset ve production-bundle sınırları lokal olarak doğrulanıyor; ancak çalışabilir native toolchain, imzalı IPA/AAB, fiziksel cihaz kanıtı ve mağaza teslim kanıtı yok. `SIGNED_BUILD=NOT_READY`, `STORE=NOT_READY`, `DEVICE=NOT_RUN`, `CAPACITY=NOT_RUN`.

Bu rapor, Expo export çıktısını imzalı uygulama veya store-ready paket olarak yorumlamaz.

## Değişmez kaynak kimliği

Salt-okunur mobile checkout:

| Alan | Değer |
|---|---|
| Worktree | `/Users/kaantufan/Desktop/neryth-mobile-v1` |
| Branch | `codex/mobile-app-v1` |
| Commit (exact) | `d77d1a242014c0ab76dcab5fffce242cfd13a26a` |
| Commit tree | `4d1590aecf861c527b270c74fb5f21a828f3756e` |
| Parent | `f0c52956038410dc9b7d45fbf89f680a74ccb1d4` |
| Commit | `fix(mobile): close debug scan fstat lifecycle` |
| Worktree durumu | Yalnızca mevcut untracked `scripts/mobile-e2e/android-build-control 2.mjs`; silinmedi, taşınmadı veya stage edilmedi |

Bu rapor product worktree’deki tek yeni dosyadır; mobile checkout’a commit yazılmadı.

## Statik sözleşme ve lokal test kanıtı

Mobile package Expo `57.0.11`, React Native `0.86.2` ve Node `>=22.13.0` ister; paket script’lerinin `pre*` kancaları önce `../shared` build’ini çalıştırır (`mobile/package.json:7-37,90-92`). Aşağıdaki doğrudan binary/test komutları, bu kancayı bypass ederek mevcut checkout’taki test sözleşmesini ölçer:

| Gate | Komut / kanıt | Sonuç |
|---|---|---|
| Asset manifest/magic/hash | `npm run verify:assets --prefix mobile` | **PASS** — 10 manifest asset’i, 5 app-config asset’i, 0 static import; manifest SHA-256 `4226e726345399a72495c892d938edf704e69c3a3042ad27ff4f07667d9e166d` |
| Production E2E boundary | `npm run verify:e2e-release-boundary --prefix mobile` | **PASS** — geçici iOS Expo export içinde 1 bundle artifact’ında disposable marker yok; geçici çıktı temizlendi |
| Contract suite | Her `mobile/tests/contracts/*.test.cjs` dosyası ayrı `node --test` | **PASS** — 13 suite / 60 test, 60 pass / 0 fail |
| Unit | `node --test mobile/tests/unit/*.test.cjs` | **PASS** — 1 suite / 2 test |
| Kernel | `mobile/node_modules/.bin/jest --runInBand mobile/tests/kernel` | **PASS** — 14 suite / 227 test |
| Components | `mobile/node_modules/.bin/jest --runInBand mobile/tests/components` | **PASS** — 5 suite / 54 test |
| Direct TypeScript | `mobile/node_modules/.bin/tsc --noEmit` | **PASS** (mevcut checkout; temiz kurulum kanıtı değil) |
| Direct lint | `mobile/node_modules/.bin/eslint . --max-warnings=0` | **PASS** |
| Doğrudan toplam | Yukarıdaki bağımsız testler | **PASS** — 33 suite / 343 test |

Asset kontrolü manifest alanlarını, allowlist uzantıları, regular/non-symlink dosyaları, magic bytes, 50 MiB genel/1 MiB SVG boyut sınırını ve SHA-256 eşleşmesini denetliyor (`mobile/scripts/verify-bundled-assets.cjs:15-19,41-89,121-170`). Production boundary geçici export’ta disposable E2E marker’larını tarıyor ve çıktıyı siliyor (`mobile/scripts/verify-e2e-release-boundary.cjs:9-59`). Metro da üretimde disposable E2E modülünü kapatıyor ve asset hardening sonucunu bağlıyor (`mobile/metro.config.cjs:5-27,29-60`).

### Paket kancası blocker’ı

`npm run test:contract --prefix mobile` (aynı şekilde `npm run typecheck`, `npm run lint` ve `npm test` kancalı akışları) `pre*` içindeki `npm run build:shared` adımında duruyor:

```text
error TS2688: Cannot find type definition file for 'chai 2'.
error TS2688: Cannot find type definition file for 'deep-eql 2'.
error TS2688: Cannot find type definition file for 'estree 2'.
```

`shared/node_modules/@types/` altında hem normal hem de `chai 2`, `deep-eql 2`, `estree 2` isimli kalıntılar mevcut; `estree` paketi ise yok. Bu nedenle doğrudan testlerin yeşil olması, temiz `npm ci` + shared build gate’inin yeşil olduğu anlamına gelmez. Önce temiz, Node 22.13 uyumlu bağımlılık kurulumu ve reproducible shared build doğrulanmalıdır.

## Runtime/toolchain sınırı

| Alan | Gözlem | Gate |
|---|---|---|
| Node | `v24.6.0`; package/CI tabanı `>=22.13.0` | **DRIFT** — release kanıtı Node 22.13 ile tekrarlanmalı |
| Java/Javac | `/usr/bin/java` ve `/usr/bin/javac` mevcut; ikisi de `Unable to locate a Java Runtime` ile çalışmıyor | **BLOCKED** — Android native build |
| Android SDK | `sdkmanager` mevcut fakat Java runtime hatasıyla çalışmıyor; `ANDROID_HOME`/`ANDROID_SDK_ROOT` unset | **BLOCKED** |
| ADB | `adb` bulunamadı | **BLOCKED** — Android cihaz/uygulama kanıtı |
| Gradle | `9.6.1`, yalnızca Homebrew JVM 26.0.2 raporluyor; bu Android SDK/ADB veya Expo native project kanıtı değildir | **NOT_READY** |
| iOS native tree | `mobile/ios` yok; `mobile/android` yalnız ignored/yarım generated dosya isimleri içeriyor (`gradlew 3.bat` vb.) | **BLOCKED** — temiz native build |
| Xcode/simülatör | Xcode `26.1.1` mevcut; booted simulator yok, listelenenler `Shutdown`; fiziksel cihaz yok | **NOT_RUN** |
| EAS/Fastlane | `eas` ve `fastlane` bulunamadı | **BLOCKED** — credentialed release pipeline |

`app.json` doğru görünen kimlik ve platform sınırlarını tanımlıyor: iOS bundle `com.neryth.cmms`, iOS 16.4, Android package `com.neryth.cmms`, min/compile/target API `29/36/36`, cleartext kapalı ve geniş izinler engelli (`mobile/app.json:10-23,82-105,187-208`). Bunlar source configuration kanıtıdır; derlenmiş binary, runtime davranışı veya store kabulü değildir.

## Store/signed build durumu

EAS’ta development/preview internal ve production store + Android app-bundle profilleri tanımlı (`mobile/eas.json:1-23`), fakat `submit` bölümü, EAS project ID’si, credentials, signing certificate/provisioning profile veya keystore repo’da yok. README de development-build/CNG sınırını ve Expo Go’nun kanıt olmadığını açıkça söyler (`mobile/README.md:3-15,17-40`). Önceki commissioning paketi de `DRAFT / DO NOT SUBMIT / DO NOT DEPLOY` ve fiziksel cihaz, signing, store review, capacity kanıtlarını kapsam dışı bırakıyor (`docs/mobile-v1/README.md:1-9,31-47,66-75`).

Bu görev sırasında **EAS build/submit, App Store Connect veya Play Console işlemi, `expo prebuild --clean`, native proje üretimi, simulator boot, fiziksel cihaz kurulumu, signing veya store mutation çalıştırılmadı**.

## Kapanış için gerekli sonraki kanıtlar

1. Mobile ve shared için temiz isolated checkout’ta Node 22.13 ile `npm ci`; `@types/*` kalıntılarını kaldırıp `npm run build:shared` ve kancalı mobile gate’lerini yeşile almak.
2. Desteklenen JDK + Android SDK 36/build-tools + `adb` kurulumunu doğrulamak; disposable checkout’ta normal `expo prebuild --no-install` ile Android/iOS native ağacını üretip Gradle/Xcode build almak.
3. Gerçek Android ve iOS cihazlarda SQLCipher/SecureStore/biometric/backup/camera/RTL/accessibility/push/deep-link senaryolarını çalıştırmak ve evidence artifact’larını exact commit’e bağlamak.
4. Credentialed EAS production build ile imzalı AAB/IPA üretmek; artifact SHA/attestation, privacy/account-deletion URL, reviewer access, Play/App Store metadata ve staged submission kanıtlarını kaydetmek.
5. Dağıtık, production-benzeri kapasite koşusunu ayrı gate olarak tamamlamak; lokal test veya Expo export’u kapasite/store readiness yerine koymamak.
