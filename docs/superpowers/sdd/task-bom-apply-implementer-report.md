# BOM Apply implementer report

## Durum

Tamamlandı. Değişiklikler, Decimal/CAS/idempotency sözleşmesini taşıyan
`codex/maintenance-cp2-cp4` tabanlı geçici checkout'ta bırakıldı:
`/Users/kaantufan/Desktop/neryth-bom-apply` (commit atılmadı).

## Yapılanlar

- `backend/src/services/workOrderMaterialService.ts`
  - `applyBomToWorkOrder` eklendi.
  - Aktif work order, aktif part/system/facility ve aynı company/facility
    içindeki BOM envanter satırları fail-closed doğrulanıyor.
  - BOM satırları Decimal quantity + güncel inventory version ile explicit
    consume payload'una dönüştürülüyor; mevcut transaction/CAS/immutable
    movement/audit command akışı kullanılıyor.
  - Aynı idempotency key'in başarılı komut replay'i BOM tekrar okunmadan
    döndürülüyor; stok version artışı retry hash'ini bozmaz.
- `backend/src/routes/workOrderMaterials.ts`
  - `POST /work-orders/:id/materials/apply-bom` eklendi.
- `frontend/src/services/api/workOrderMaterials.ts`, `api/index.ts`
  - Apply BOM API ve tipleri eklendi.
- `frontend/src/components/workorders/WorkOrderMaterials.tsx`
  - Part bağlı aktif iş emirlerinde Apply BOM butonu, aynı-key duplicate-click
    kilidi ve mutation hata/başarı durumları eklendi.
- `frontend/src/pages/WorkOrderDetail.tsx`
  - `partId` bileşene aktarılıyor.
- 11 locale dosyası
  - Apply BOM durum/başarı/hata metinleri parity korunarak eklendi.
- Testler
  - Service: BOM payload dönüşümü, idempotent replay ve cross-facility fail-closed.
  - UI: aynı idempotency key ile tek çağrı ve ikinci tıklama kilidi.

## Doğrulama

- `backend`: `npm test -- --run src/services/workOrderMaterialService.test.ts` — 10/10 geçti.
- `backend`: `vitest run --run src/routes/workOrderMaterials.test.ts` — 1/1 geçti.
- `backend`: migration contract testleri — 9 geçti, 1 mevcut opt-in skip.
- `backend`: `npm run build` — geçti.
- `backend`: `npm run lint -- --no-warn-ignored` — geçti.
- `frontend`: `npm test -- --run src/components/workorders/WorkOrderMaterials.test.tsx` — 3/3 geçti.
- `frontend`: `npm run build` — geçti.
- `frontend`: `npm run lint -- --no-warn-ignored` — geçti.
- root: `node scripts/check-i18n-parity.js --strict` — 11 locale, 2435/2435 key, missing/extra/empty 0.
- root: `npm run check:i18n-leak` — geçti.
- `git diff --check` — geçti.

## Açık riskler / sınırlar

- Bu checkout mevcut landing checkout'tan ayrıdır; canlı `/Users/kaantufan/Desktop/neryth`
  branch'inde Decimal/CAS work-order material dosyaları yoktur. Parent agent'in
  maintenance branch akışına bu worktree değişikliklerini alması gerekir.
- Apply BOM komutu mevcut BOM quantity'lerini her yeni idempotency key ile
  yeniden tüketir; aynı key replay-safe'tir. Farklı key ile tekrar uygulama
  bilinçli olarak yeni tüketim komutudur.
- Gerçek PostgreSQL/production deployment bu görevde çalıştırılmadı; mevcut
  migration ve database guard sözleşmesi değiştirilmedi.
