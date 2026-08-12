# Task 28 — Accessibility core state contract

- Durum: **PARTIAL_STATIC_ONLY / BROWSER_GATE_PENDING**
- Checkout: `/Users/kaantufan/Desktop/neryth-prod-12aug`
- Task başlangıcında gözlenen branch HEAD'i: `cf0625acd28c12180c6cd21c859914419ca29dbb`
- Task28 commit öncesi mevcut parent HEAD'i: `9b4ce158d4ff8406036f118592c45c649a2d2c43`
- Kapsam: yalnız `tests/e2e/accessibility-core.spec.ts` ve bu rapor.
- Üretim/provider/store değişikliği: **yok**.

## Uygulanan sözleşme

`tests/e2e/accessibility-core.spec.ts` kritik tenant yüzeylerini kaynak seviyesinde kilitler:

| Route | Kaynak durum sözleşmesi |
|---|---|
| `/login` | başlık/form-label association, submit loading+disabled, validation/request error |
| `/dashboard` | loading skeleton, heading |
| `/work-orders` | loading/empty, semantic view/filter controls, heading |
| `/maintenance` | loading/error, scope-change status, mutation disabled, heading/filter labels |
| `/facilities` | loading/error/empty, heading/action labels |
| `/access-management` | loading/error alert, live/empty status, disabled controls + associated errors, heading |
| `/slas` | feature-disabled, loading/error/empty, dialog+mutation disabled, heading |
| `/checklists` | loading/empty, dialog+field labels, mutation disabled, heading |
| `/material-requests` | loading/error/empty, offline status + disabled mutation, semantic tabs/controls, heading |

Her route için `App.tsx` route kaydı ve mevcut guard (`RequireNavigation`, `RequireFeature`, `TenantAccessRoute` veya `DashboardRoute`) doğrulanıyor. İlgili page test dosyasının checkout’ta bulunması da statik kapıdan geçiyor.

## Browser guard

İkinci test axe ile aynı matrix’i gerçek browser’da tarar; ancak şu üç koşul olmadan çalışmaz:

1. `E2E_ENABLE_ACCESSIBILITY_CORE=1`
2. loopback `E2E_BASE_URL` (`localhost`, `127.0.0.1` veya `::1`)
3. açık disposable `E2E_ADMIN_EMAIL` ve `E2E_ADMIN_PASSWORD`

Tarama `reducedMotion: reduce` ile çalışır ve axe `incomplete`, `violations` veya suppressions kabul etmez. Bu checkout’ta disposable backend/credentials ile canlı browser akışı çalıştırılmadı; dolayısıyla axe sonucu, rendered focus/contrast veya gerçek state geçişi hakkında release kanıtı üretilmedi.

## RED → GREEN kanıtı

- İlk Playwright yüklemesi `ReferenceError: exports is not defined in ES module scope` verdi; test dosyasındaki export kaldırıldı.
- Sonraki yükleme `ReferenceError: require is not defined in ES module scope` verdi; `fileURLToPath` bağımlılığı kaldırılıp repo kökü `process.cwd()` ile sabitlendi.
- Son komut: `E2E_ENABLE_ACCESSIBILITY_CORE=1 npx playwright test tests/e2e/accessibility-core.spec.ts --reporter=list`
- Sonuç: **1 passed, 1 skipped**, 2 test (statik sözleşme geçti; browser testi guard ile skip).
- Skip sebebi: explicit disposable admin credentials yok; bu beklenen `PARTIAL_STATIC_ONLY` guard davranışıdır.
- `git diff --check`: PASS.

## Release sınırı ve sonraki adım

Bu çalışma statik route/state wiring kanıtıdır; gerçek browser kanıtı değildir. Release kararı için owner-approved disposable loopback stack, seeded admin, browser binary ve axe artifact’leriyle aynı spec yeniden çalıştırılmalı; ardından `PARTIAL_STATIC_ONLY` durumu kaldırılmadan önce tüm route’ların canlı sonucu rapora eklenmelidir. Product checkout’taki diğer dirty dosyalara dokunulmadı.
