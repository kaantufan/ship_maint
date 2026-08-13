# Faz E — Task 22 Native Mobile Client Checkpoint

Durum: `DONE_LOCAL_CLIENT_CONTRACT`

Mobil yayın durumu: `NOT_READY_DEVICE_SIGNING_STORE_EVIDENCE_MISSING`

Tarih: 2026-08-12

Worktree: `/Users/kaantufan/Desktop/neryth-prod-12aug-mobile-client`

Branch: `codex/Neryth_prod_12Aug-mobile-client`

## Immutable sınırlar

- Korunan mobil kaynak SHA: `d77d1a242014c0ab76dcab5fffce242cfd13a26a` (`fix(mobile): close debug scan fstat lifecycle`).
- Task 22 başlangıç SHA: `2c8beba1838519ad73dadcf85d5646d03ea25507`.
- Task 22 client code SHA: `64a0bc0f422b340524461f1663f8094ef7ba62fc`.
- Bağlanan server field contract SHA: `00563b0ded6e60601e78e2e091ba1971f09e2267`.
- Bağlanan server attachment dilimi: `d3d49d8`; PostgreSQL attachment gate: `7d3a449`.
- Uygulanan mobil commitleri:
  - `e6c9306` — Android CNG provenance manifestini tracked plugin girdisine yeniden bağladı.
  - `372b9bb` — mobil approval/correction davranışını exact server kontratına fail-closed bağladı.
  - `64a0bc0` — vendored shared push wire şemasını server `00563b0` ile functional-exact hizaladı.
- `/Users/kaantufan/Desktop/neryth-mobile-v1` ve korunan untracked `scripts/mobile-e2e/android-build-control 2.mjs` okunmadı, değiştirilmedi, stage edilmedi veya silinmedi.
- Mobil branch topluca merge edilmedi; yalnız bu izole client delta üretildi.

## Kapatılan kontrat açığı

Server `00563b0`, `APPROVE` ve `REQUEST_CORRECTION` komutlarını bilinçli olarak `409 MOBILE_APPROVAL_COMMAND_UNAVAILABLE` ile reddediyor. Önceki native client bu komutları yönetici UI'ında etkin gösteriyor ve transporta gönderiyordu.

Yeni davranış:

1. Viewer ve technician için deny-by-default review RBAC kontrolü önce çalışıyor.
2. Yetkili reviewer için approval/correction komutları transport çağrısından önce `MOBILE_APPROVAL_COMMAND_UNAVAILABLE` ile duruyor.
3. UI, pending approval durumunda iki aksiyonu görünür fakat disabled gösteriyor.
4. UI açıkça web çalışma alanını işaret ediyor ve sunucuya hiçbir değişiklik gönderilmediğini söylüyor.
5. Açıklama 11 locale'de mevcut; Arapça native RTL yön kaynağı ve navigation kontratı korunuyor.
6. Sahte success, optimistic review veya locally-applied approval üretilmiyor.

## TDD makbuzu

Kırmızı testler:

- `mobile/tests/kernel/field-operations.test.ts`: manager approval/correction çağrıları transporta ulaştığı için 2 test kırmızıydı.
- Aynı dosyada deny-by-default sırası testi, ilk implementasyonda viewer/technician için yanlışlıkla `MOBILE_APPROVAL_COMMAND_UNAVAILABLE` döndüğü için 2 test kırmızıydı.
- `mobile/tests/components/work-approval-unavailable.test.tsx`: `work-approval-unavailable` yoktu ve approve düğmesi etkindi.
- `mobile/tests/contracts/locales.contract.test.cjs`: `field.work.approvalUnavailable` hiçbir locale'de yoktu.
- Android build-control hostile gate, `2c8beba` içindeki network-security plugin değişikliğinin provenance manifestine işlenmemiş olduğunu yakaladı: `Android build provenance CNG input drifted`.
- Shared contract testi, client vendored şemasının serverın opaque bounded APNs token wire kontratını reddettiğini gösterdi: `expected false to be true`.

Minimum implementasyon sonrası focused sonuç:

- Kernel + component: `37/37 PASS`.
- Locale contract: `3/3 PASS`.
- Shared focused: `8/8 PASS`; shared full: `23/23 PASS`.
- Native push security + field focused: `50/50 PASS`; provider-format doğrulaması native katmanda kaldı.
- Typecheck: exit `0`.
- Lint: exit `0`, warning `0`.
- `git diff --check`: exit `0`.

## Task 22 capability doğrulama matrisi

| Capability | Kod/kanıt yüzeyi | Sonuç |
|---|---|---|
| Device-bound login/refresh/logout + biometric unlock | `session`, `authGateway`, `runtime-composition`, secure-store kernel testleri | `PASS_LOCAL` |
| Assigned facility/work-order read model | assigned-work, field query scope ve work detail testleri | `PASS_LOCAL` |
| Offline progress/checklist/comment/evidence mutation | work-execution, sync journal ve evidence testleri | `PASS_LOCAL` |
| Trusted clock + authz invalidation | trusted-clock, authorization ve late-result fence testleri | `PASS_LOCAL` |
| Deterministic conflict/manual recovery | sync + field recovery/idempotency testleri | `PASS_LOCAL` |
| Encrypted evidence vault + bounded upload recovery | evidence/vault contracts ve kernel testleri | `PASS_LOCAL` |
| Signed/authorized contextual QR only | field role/facility checks ve contextual QR UI/contract testleri | `PASS_LOCAL` |
| Push/deep-link authorization recheck | delivery-security ve field runtime testleri | `PASS_LOCAL` |
| Tenant/facility/user switch cleanup | session generation, logout coordinator ve runtime composition testleri | `PASS_LOCAL` |
| 11 locale + Arabic RTL | locale parity, native permission locale ve RTL navigation testleri | `PASS_LOCAL` |
| Server approval boundary | runtime preflight + disabled UI + 11 locale explanation | `PASS_LOCAL` |

`PASS_LOCAL`, gerçek emulator/device veya signed artifact kanıtı anlamına gelmez.

## Exact-SHA doğrulama sonuçları

Tüm aşağıdaki sonuçlar code SHA `64a0bc0f422b340524461f1663f8094ef7ba62fc` üzerinde yeniden alındı. Bu koşu sırasında yalnız bu tracked rapor dosyası henüz commitlenmemişti; ürün/shared/mobile kaynakları ve index temizdi.

| Komut | Sonuç | Test/kanıt sayısı | Skip |
|---|---|---:|---:|
| `npm test --prefix shared` | PASS | `23/23` | `0` |
| `npm test --prefix mobile -- --runInBand` | PASS | unit `2/2`, kernel `231/231`, component `55/55` | `0` |
| `npm run test:contract --prefix mobile` | PASS | `62/62` | `0` |
| Android debug/release/runner/native hostile suite | PASS | `99/99` | `0` |
| `npm run typecheck --prefix mobile` | PASS | TypeScript exit `0` | `0` |
| `npm run lint --prefix mobile` | PASS | ESLint exit `0`, warning `0` | `0` |
| `node mobile/scripts/verify-bundled-assets.cjs` | PASS | 10 manifest asset, 5 app-config, 0 static import | `0` |
| `node mobile/scripts/verify-e2e-release-boundary.cjs` | PASS | 1 production bundle artifact | `0` |
| `node --check` build-control/debug-scan | PASS | 2 script parse gate | `0` |
| `git diff --check` | PASS | whitespace exit `0` | `0` |

Toplam benzersiz test sonucu: `472 PASS`, `0 FAIL`, `0 SKIP`.

Ortam notu: Bu isolated client turu Node `v24.6.0` / npm `11.5.1` ile çalıştı. Final ürün candidate'ı CI ile aynı Node 22.13 hattında yeniden koşmalıdır. `npm test -- --runInBand`, npm 11'de gelecekte kaldırılacak unknown-config warning'i üretti; test runner sonucu yeşildir fakat script argüman iletimi ileride sadeleştirilmelidir.

## Build-control blocker ve düzeltme

`2c8beba`, `mobile/plugins/withNerythAndroidNetworkSecurity.cjs` dosyasını clean-checkout portability için değiştirmiş fakat `scripts/mobile-e2e/android-build-template-provenance.json` içindeki immutable input hashini güncellememişti. Hostile runner doğru biçimde fail etti.

`e6c9306`, yalnız tracked plugin SHA-256 değerini provenance manifestine bağladı. Sonraki hostile suite `99/99` geçti; persistent initial `fstat`, close/unlink/fsync, symlink/inode replacement ve orphan cleanup senaryoları dahil edildi. Bu sonuç kaynak lifecycle gate'idir; gerçek APK/AAB üretildiği anlamına gelmez.

## Shared wire alignment

Bağımsız review, client branch'teki vendored `MobilePushRegistrationSchema` ile server `00563b0` arasında wire-level drift adayı buldu. Client şeması APNs tokenını tam 64 hex, FCM tokenını client-format regex'i ile sınırlarken server kontratı tokenı provider-opaque, non-empty ve en fazla 4096 byte olarak tanımlıyordu.

`64a0bc0` ile shared wire şeması server dosyasıyla functional-exact hale getirildi; exact source diff yalnız whitespace içeriyor. Güvenlik gevşetilmedi: gerçek cihazdan gelen tokenın provider/platform biçimi `mobile/src/delivery/notifications.ts` içindeki `normalizeNativeToken` sınırında doğrulanmaya devam ediyor ve foreign token testi geçiyor. Böylece shared API wire compatibility ile native provider doğrulaması ayrı sorumluluklarda tutuldu.

## Scope gate

Ürün checker'ı `scripts/check-neryth-prod-12aug-scope.cjs` bu mobil source line'da bulunmuyor. Ürün worktree'sindeki checker `--repo` desteklese de mobil branch'te zorunlu `docs/specs/NERYTH_PROD_12AUG_SCOPE.md` bulunmadığı için fail-closed olarak çalışmayı reddetti. Bu durum yeşil sayılmadı.

- Task delta added-line taramasında excluded runtime/entegrasyon eklenmedi.
- Otomatik ödeme/faturalandırma, paywall, WhatsApp Business, sensor/edge, harici telemetri, telemetri işleme ve OCR açılmadı.
- Final product integration SHA üzerinde canonical scope checker tekrar zorunludur.

## Açık riskler ve Task 23/24 kapıları

1. Android API 36 emulator acceptance bu Task 22 turunda çalıştırılmadı.
2. iOS simulator acceptance bu Task 22 turunda çalıştırılmadı.
3. Fiziksel cihazda camera/QR, biometric, Keychain/Keystore ve network transition kanıtı yok.
4. Signed AAB/APK veya iOS archive üretilmedi; signature/entitlement/ATS/privacy-manifest readback yok.
5. App Store Connect veya Play Console upload/submit yapılmadı.
6. Gerçek PostgreSQL convergence server-integration diliminde ayrıca kanıtlanır; bu client-only turu DB davranışı iddiası üretmez.
7. Product scope checker ve final Node 22.13 quality gate entegrasyon SHA üzerinde bekliyor.
8. Native approval/correction, server atomik version-binding desteği gelene kadar bilinçli olarak kapalı kalmalıdır.

Bu nedenle Task 22 client kontratı local olarak tamamlandı; Task 23 fiziksel/emulator convergence ve Task 24 signed/store paketi tamamlanmadan mobile için `RELEASE_READY` veya `READY_FOR_STORE_APPROVAL` denmez.

## Entegrasyon sırası

Client PR'da commitler sırasıyla review edilmelidir:

1. `e6c9306` — provenance rebind.
2. `372b9bb` — approval boundary + UI/i18n/tests.
3. `64a0bc0` — shared push wire contract alignment.

Server integration `00563b0` ile client PR ayrı review/merge kapılarıdır. Production, provider, DNS, store veya gerçek kullanıcı mutasyonu yapılmadı.

## 2026-08-12 dependency remediation addendum

`fb86ffa8b56f2fffcdc8631a9eed46cbf4238805` üzerinde Metro build zincirindeki `image-size@1.2.1` için iki HIGH sonsuz döngü bulgusu (`GHSA-w3rx-r6r6-pgpr`, `GHSA-5p2g-fcmc-qvqq`) kapatıldı.

- Gerçek reachability `Metro Assets.js -> image-size` olarak doğrulandı; etki native export/CI build-time DoS, shipped uygulama runtime parserı değil.
- ICNS ve JXL hostile subprocess testleri yama öncesi 1 saniye sonunda `SIGTERM` ile kırmızıydı.
- MIT upstream 1.2.1 runtime ağacı `image-size@2.0.3-neryth.0` private fork olarak vendored edildi; pozitif ilerleme ve bounds guardları eklendi.
- Direct `file:` dependency ve `$image-size` override ile Metro fresh `npm ci` sonrasında aynı fork'a çözüldü.
- Exception listesi boşaltıldı; full mobil audit `0` total bulgu istiyor. Upstream tarball/license/patched-tree digestleri fail-closed policy ve regression testleriyle bağlı.
- Node 22.13 fresh install sonrası toplam Task 22 regresyonu `478 PASS`, `0 FAIL`, `0 SKIP`; Android/iOS Expo exportları geçti.
- Ayrıntılı tehdit, patch ve kanıt raporu: `docs/audits/mobile-image-size-dos-20260812.md`.

Bu addendum fiziksel cihaz, signed build veya store kanıtı üretmez; Task 23/24 sınırı değişmedi.
