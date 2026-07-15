# CP2 P1 Fix Wave — Kapanış Raporu

Tarih: 2026-07-15
Branch: `codex/maintenance-cp2-cp4`
Commit: branch checkpoint (final SHA is recorded in git history)

## Kapsam

Bu fix wave, bağımsız reviewer'ın CP2 kapanış raporundaki dört P1 bulgusunu kapattı. Kullanıcı akışının yanlış facility'ye, pasif facility'ye veya yanlış role güvenerek veri okuyup yazamaması hedeflendi. P2 kapsamındaki UI hata/retry durumu, React Query facility partition'ı ve aktif facility cascade'i de aynı dalgada tamamlandı.

## P1 bulguları ve uygulanan düzeltmeler

### P1-1 — Running-hours facility scope ve PartAssignment ACL

`backend/src/routes/runningHours.ts`:

- POST ve GET önce `getAccessibleFacilityIds()` ile aktörün güncel, aktif facility atamalarını çözüyor.
- Part sorgusu `part.deletedAt`, `system.deletedAt`, `facility.deletedAt` ve `facility.isActive` ile aynı parent graph içinde scope ediliyor.
- `PartAssignment` artık teknisyene erişim yetkisi vermiyor. Part assignment yalnızca bildirim alıcılarının operasyonel listesi olarak kalıyor.
- GET history de POST ile aynı facility sınırını kullanıyor; pasif/silinmiş/foreign parent 404 ile metadata-safe kalıyor.
- Validation, not-found, disabled, backwards-reading ve database hataları canonical `{ error: { code, message } }` envelope'ına taşındı.

### P1-2 — Maintenance review/update/delete actor authorization

`backend/src/services/maintenanceService.ts`:

- Update, review ve delete artık `maintenanceRecord → part → system → facility` parent predicate'i ile aktörün facility scope'unda çözülüyor.
- `ADMIN` ve `SUPER_ADMIN` tek tenant-admin kontrolünde birlikte ele alınıyor.
- Facility ataması kaldırılmış bir teknisyen için kayıt artık `Record not found` olarak fail-closed dönüyor.
- `SUPER_ADMIN` artık review/update/delete için ADMIN ile aynı tenant-admin haklarına sahip.
- Review'in mevcut active-facility transaction doğrulaması korunuyor; BOM approval'da örtülü stok düşümü yapılmıyor.

### P1-3 — Manager work-order list scope

`backend/src/routes/workOrders.ts`:

- MANAGER listesi güncel active facility assignments ile scope ediliyor.
- Foreign veya artık atanılmamış facility selector, list/count sorguları çalışmadan önce `403 FACILITY_ACCESS_DENIED` ile reddediliyor.
- Selector verilmezse manager yalnızca `facilityId IN activeAssignedFacilities` kayıtlarını görebiliyor.

### P1-4 — Work-order material parent fail-closed

`backend/src/services/workOrderMaterialService.ts`:

- Work-order parent resolve sorgusu `facility: { deletedAt: null, isActive: true }` koşulunu zorunlu kılıyor.
- Technician facility assignment doğrulaması da aynı active/deleted facility relation'ı kontrol ediyor.
- Pasif/silinmiş facility'deki work order, material read/consume/return akışlarında `WORK_ORDER_NOT_FOUND` ile görünmez kalıyor.

## P2 düzeltmeleri

### P2-1 — WorkOrderMaterials loading/error/retry

`frontend/src/components/workorders/WorkOrderMaterials.tsx`:

- Inventory sorgusu için ayrı loading (`role=status`), error (`role=alert`) ve retry durumu eklendi.
- Inventory error artık boş liste gibi gösterilmiyor; retry sonrası başarılı boş liste `inventory.emptyForFilters` ile ayrıştırılıyor.
- Inventory yüklenirken/hata verirken selector ve consume aksiyonu disabled kalıyor.
- Bozuk numeric stock değeri seçenek listesini render ederken komponenti düşürmüyor.

### P2-2 — Facility-aware parts query key

`frontend/src/services/queryKeys.ts`, `frontend/src/components/WorkOrderCreateModal.tsx`, `frontend/src/pages/Maintenance.tsx`:

- `queryKeys.parts.bySystem(systemId, facilityId)` artık facility'yi cache partition'ına dahil ediyor.
- Aynı system UUID'si farklı facility context'lerinde önceki facility'nin parça listesini yeniden kullanamıyor.
- İki tüketici ve ortak cascade testleri yeni canonical key'e taşındı.

### P2-3 — Active facility cascade

`backend/src/routes/facilities.ts` ve `backend/src/routes/systems.ts`:

- Facility listesi yalnızca `deletedAt: null, isActive: true` kayıtlarını döndürüyor.
- System list/detail sorguları active, undeleted facility relation'ı zorunlu kılıyor.
- Mevcut parts/maintenance active parent scope'larıyla birlikte UI cascade pasif facility'yi seçenek olarak alamıyor.

## Test-first kanıtı

Kaynak değişmeden önce eklenen hostile testler beklenen şekilde kırmızıydı:

- Backend P1 testleri: 7 failure (manager foreign facility, maintenance scope/SUPER_ADMIN, material active parent, running-hours scope/ACL).
- Frontend P2-1 testleri: 2 failure (inventory loading/error/retry UI yoktu).

Kaynak düzeltmelerinden sonra:

- CP2 fix-wave focused backend: **339 passed / 339**.
- CP2 fix-wave affected frontend: **44 passed / 44**.
- Full backend: **2,860 passed / 2,897**, **37 skipped**, 0 failed.
- Full frontend: **2,093 passed / 2,093**, 0 failed.
- Backend `npx tsc --noEmit`: **pass**.
- Frontend `npx tsc --noEmit`: **pass**.
- Değişen backend kaynak dosyaları için ESLint: **pass, 0 error/0 warning**.
- Değişen frontend kaynak dosyaları için ESLint: **pass, 0 error/0 warning**.

## P2-4 — BOM direct consumption kabul sınırı (bu rapordan sonra kapatıldı)

Bu rapor yazıldığı sırada BOM üzerinden maintenance approval'a implicit stok düşümü eklenmemişti. O sınır, sonraki CP3/BOM Apply wave'inde explicit WorkOrderMaterials akışına bağlandı. Tarihsel kabul sınırı şuydu:

1. BOM satırı planlama/öneri verisidir.
2. Gerçek stok tüketimi yalnızca explicit WorkOrderMaterials consume command'ı ile yapılır.
3. Consume command mevcut CP3 ledger, Decimal quantity, version CAS, idempotency ve stock movement zincirini kullanır.
4. Aynı fiziksel malzemenin maintenance approval + work-order approval nedeniyle iki kere düşmesi engellenir.

Güncel durum için `task-bom-apply-implementer-report.md` ve CP3 final review raporu esas alınmalıdır; bakım formu doğrudan stok düşümü yapmaz, BOM Apply üzerinden explicit work-order material command'ı kullanır. Böylece Decimal miktar, inventory CAS, idempotency ve audit zinciri bypass edilmez.

## Bu wave dışında kalan / kısmen açık maddeler

- SLA configuration kaldırılmadı; mevcut implementation SLA'yı facility capability olarak opsiyonel ve default-off tutuyor. Tamamen kaldırma kararı ayrı bir migration/UI kapsamıdır.
- Procurement approval inbox, teknisyenin parça talebi bildirimi ve tenant-admin hesabı/rol yönetimi bu CP2 fix wave'inin değişen dosyaları arasında değildir; CP4 procurement review akışıyla birlikte doğrulanmalıdır.
- Çalışan branch'te paralel CP3/CP4 değişiklikleri bulunduğu için bu rapor yalnızca yukarıdaki dosya ve akışların kanıtıdır; yeni bir deploy veya production migration yapılmadı.
