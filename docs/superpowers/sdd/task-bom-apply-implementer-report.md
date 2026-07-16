# BOM Apply implementer report

## Durum

Tamamlandı. Değişiklikler Decimal/CAS/idempotency sözleşmesini taşıyan
`codex/maintenance-cp2-cp4` dalına alındı. Son idempotency/race sertleştirmesi
`dab6c91`, coverage wave ise `d71d945` commit'indedir.

## Yapılanlar

- `backend/src/services/workOrderMaterialService.ts`
  - `applyBomToWorkOrder` eklendi.
  - Aktif work order, aktif part/system/facility ve aynı company/facility
    içindeki BOM envanter satırları fail-closed doğrulanıyor.
  - BOM satırları Decimal quantity + güncel inventory version ile explicit
    consume payload'una dönüştürülüyor; mevcut transaction/CAS/immutable
    movement/audit command akışı kullanılıyor.
- `applyBomToWorkOrder` içinde aynı idempotency key'in başarılı komut replay'i BOM tekrar okunmadan
    döndürülüyor; stok version artışı retry hash'ini bozmaz.
- BOM komutları `commandSource=BOM_APPLY` işareti taşır ve aynı work order/part
  için başarılı Apply BOM komutundan sonra farklı key ile ikinci uygulama
  `BOM_ALREADY_APPLIED` ile reddedilir. Guard artık work-order satırı kilidi
  alındıktan sonra transaction içinde de tekrar çalışır; iki farklı key'in
  aynı anda preflight'ı geçmesi ikinci stok düşümüne yol açamaz. Work-order
  part yarışında da command fail-closed kalır.
- `getWorkOrderMaterials` completed `BOM_APPLY` command projectionını
  (`bomApplied`, `bomAppliedAt`) döndürür; reload veya başka sekme Apply BOM'u
  tekrar kullanılabilir göstermiyor.
- `backend/prisma/migrations/20260715110000_work_order_bom_apply_marker/migration.sql`
  önceki trigger'ın manuel consume için 6-key sözleşmesini koruyup yalnızca
  `commandSource=BOM_APPLY` olan 7-key sonucuna izin veren forward migration'dır.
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
- UI: persisted `bomApplied` projection sonrası duplicate Apply BOM CTA'sı
  kapalı kalıyor; bozuk geçici Decimal input'u render'ı düşürmüyor.

## Doğrulama

- `backend`: targeted service/route suites — 18/18 geçti (latest idempotency/race wave).
- `frontend`: `WorkOrderMaterials.test.tsx` — 5/5 geçti (including mounted-detail reset and second-apply lock).
- `backend`: migration contract testleri — 9 geçti, 1 mevcut opt-in skip.
- `backend`: `npm run build` — geçti.
- `backend`: `npm run lint -- --no-warn-ignored` — geçti.
- `frontend`: `npm test -- --run src/components/workorders/WorkOrderMaterials.test.tsx` — 3/3 geçti.
- `frontend`: `npm run build` — geçti.
- `frontend`: `npm run lint -- --no-warn-ignored` — geçti.
- root: `node scripts/check-i18n-parity.js --strict` — 11 locale, 2436/2436 key, missing/extra/empty 0.
- root: `npm run check:i18n-leak` — geçti.
- `git diff --check` — geçti.
- disposable PostgreSQL: forward migration `BEGIN/DO/COMMIT` ve trigger
  function replacement — geçti; tam repo Prisma deploy/prod migration bu
  görevde çalıştırılmadı.

## Açık riskler / sınırlar

- Production deployment ve gerçek tenant migration bu görevde çalıştırılmadı;
  Apply BOM trigger düzeltmesi baseline'a dokunmadan forward migration olarak
  eklendi.
