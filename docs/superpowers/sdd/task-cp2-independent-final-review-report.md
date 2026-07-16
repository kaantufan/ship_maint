# CP2 Bağımsız Final Review — Çözülmeyen / Kısmen Çözülenler

> **Historical review note:** This document records the read-only findings
> before remediation. The four P1 and three UI/scope P2 findings listed below
> were subsequently fixed and re-tested in
> `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md`; use that report and the
> branch aggregate for the current verdict.

Tarih: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Branch: `codex/maintenance-cp2-cp4`
Review tipi: read-only bağımsız review; bu review sırasında kaynak koduna commit edilmedi.

## Kısa karar

CP2-A’daki ana bakım cascade problemi ve CP3 work-order material ledger’ının temel akışı çalışıyor. Buna rağmen CP2 release checkpoint’i henüz “tamamen kapandı” denemez:

- P1: 4 doğrulanmış yetki/scope açığı.
- P2: 4 doğrulanmış UX/contract açığı veya kapsam sınırı.
- P0: 0.
- Migration/release kanıtı: eksik; CP2 planındaki Task 14 adımları hâlâ unchecked.

## Arkadaşın listesinin durumu

| Şikâyet | Durum | Kanıt / kalan sınır |
|---|---|---|
| Maintenance girişinde sistem/parça görünmüyor | **Kısmen çözüldü / ana akış GREEN** | `Maintenance.tsx` ve `WorkOrderCreateModal.tsx` facility → system → part cascade’i facility scope ile yüklüyor; loading/error/empty/retry, 403 ve stale response testleri geçiyor. Ancak `runningHours` route’u hâlâ `PartAssignment`’ı erişim şartı sayıyor ve history GET’i facility scope uygulamıyor (P1-1). Inactive facility listesi de UI’da gösterilebiliyor (P2-3). |
| Work order’da kullanılan parça stoktan düşsün | **Work-order akışı GREEN; bakım formu/BOM otomasyonu kısmi** | `WORK_ORDER_CONSUME` / `WORK_ORDER_RETURN` command’ları, Decimal miktar, inventory/line CAS, idempotent replay ve immutable `OUT/IN` hareketleri mevcut. PG16 disposable rehearsal daha önce PASS olarak raporlandı. Kullanım `WorkOrderDetail` içindeki Materials panelinden manuel seçiliyor; Maintenance create/approval doğrudan malzeme girişi yapmıyor, BOM da otomatik tüketim listesine dönüşmüyor. Bu beklenen tasarım sınırıysa GREEN; kabul kriteri “bakım formundan veya BOM’dan tek adımda düşüm” ise P2-4 ürün boşluğu. |
| Approval’ın kim yaptığı / nereden onayladığım | **UI ve mevcut approval akışı var; facility/RBAC yeniden doğrulaması eksik** | Maintenance review butonu ve `canApprove` akışı çalışıyor; fakat service review facility assignment doğrulamıyor ve `SUPER_ADMIN` açıkça approval admin sayılmıyor (P1-2). |

## P1 — release öncesi çözülmesi gerekenler

### P1-1 — Running-hours component ACL’i CP2 sözleşmesine aykırı

`backend/src/routes/runningHours.ts:33-63` POST akışı part’ı yalnızca `id` ile buluyor, sonra technician için `part.assignments.some(userId)` şartı koyuyor. CP2 sözleşmesi facility assignment’ı erişim sınırı, `PartAssignment`’ı yalnızca responsibility metadata’sı olarak tanımlıyor. Aynı nedenle facility’ye atanmış fakat parça responsibility’si olmayan technician running-hours yazamıyor.

Aynı dosyada `GET /:partId/running-hours` (`:183-205`) part erişimini hiç facility ile sınırlandırmıyor; authenticated kullanıcı company içindeki başka facility’nin running-hours geçmişini UUID bilerek okuyabiliyor. Bu route için CP2 hostile test yok; mevcut advanced route testleri yalnızca happy-path/status shape kontrol ediyor.

Beklenen düzeltme: part → system → active facility çözümünü `getAccessibleFacilityIds` ile yapmak, POST’taki PartAssignment ACL’ini kaldırmak, GET ve POST hatalarını canonical `{ error: { code, message } }` envelope’a taşımak.

### P1-2 — Maintenance review/update/delete facility scope’u yeniden doğrulamıyor

- `backend/src/services/maintenanceService.ts:183-209` review lookup yalnızca tenant/company + aktif parent arıyor; actor’ın facility assignment’ını kontrol etmiyor. Rank’ında `canApprove` olan technician/manager başka assigned olmadığı facility’deki pending kaydı approve/reject edebilir.
- `updateMaintenanceRecord` `:123-158` ve `deleteMaintenanceRecord` `:342-358` kayıtları yalnızca `id` ile buluyor. Owner kaydı facility assignment’ı kaldırıldıktan sonra da 24 saat penceresinde düzenleyebilir/silebilir.
- `reviewMaintenanceRecord` `:176-179`, `updateMaintenanceRecord` `:131`, `deleteMaintenanceRecord` `:350-355` yalnızca `ADMIN` özel durumunu tanıyor; `SUPER_ADMIN` üst rolü service seviyesinde açıkça admin kabul edilmiyor. Route hiyerarşisi bu role ulaşabilse de service approval/edit/delete reddedebilir.

Beklenen düzeltme: ortak `resolveMaintenanceParent` + actor facility authorization’ını review/update/delete için transaction içindeki son kontrolde kullanmak; `isTenantAdmin` ile `ADMIN/SUPER_ADMIN` davranışını eşitlemek; foreign/unassigned ID’leri metadata-safe tek hata olarak döndürmek.

### P1-3 — Manager work-order listesi facility-scope dışı

`backend/src/routes/workOrders.ts:109-126` facility/assignee scope’unu yalnızca `TECHNICIAN`, `VIEWER`, `REQUESTER` için ekliyor. `MANAGER` non-admin olmasına rağmen liste endpoint’i tenant’taki tüm work order’ları döndürebiliyor; ayrıca `facilityId` ile foreign facility sorgusu için ortak `assertEntityFacilityAccess` çağrısı yok.

Bu, AGENTS.md’deki “non-admin users only access assigned facilities” invariant’ına aykırı ve CP2’nin downstream operational visibility kapsamını eksik bırakıyor.

### P1-4 — Work-order material parent aktif facility olarak doğrulanmıyor

`backend/src/services/workOrderMaterialService.ts:200-224` `loadWorkOrder` yalnızca `workOrderId` + `deletedAt:null` okuyor. `facility` relation’ının `isActive/deletedAt` durumu sorgu şartı değil; facility assignment da aktif/deleted parent şartı olmadan kontrol ediliyor. Sonuç olarak legacy/inactive facility work-order’ı metadata/material read aşamasına girebilir; sonraki inventory sorgusu sessizce boş dönebilir veya domain hatası üretebilir.

Beklenen düzeltme: work order parent’ı active facility predicate’iyle çözmek; non-admin assignment’ını active facility join’i üzerinden doğrulamak; inactive/deleted parent’ı `WORK_ORDER_NOT_FOUND` veya açık `FACILITY_FORBIDDEN` ile fail-closed yapmak.

## P2 — düzeltilmesi gerekenler / kapsam sınırları

### P2-1 — WorkOrderMaterials inventory loading error’ı boş liste gibi görünebilir

`frontend/src/components/workorders/WorkOrderMaterials.tsx:43-50` inventory query’si için ayrı loading/error/empty state yok. Inventory API hata verirse dropdown yalnızca `Select` kalıyor; kullanıcı bunun “stokta parça yok” mu yoksa “envanter yüklenemedi” mi olduğunu ayırt edemiyor ve retry düğmesi yok. Aynı component `:127-157` materials error mesajını gösterdikten sonra ayrıca “No materials recorded” da render ediyor.

Bu akış için component test dosyası bulunamadı; CP3 service testleri backend ledger’ını doğruluyor, UI hata recovery’sini doğrulamıyor.

### P2-2 — Parts query key plan sözleşmesindeki facility + system ayrımını taşımıyor

`frontend/src/services/queryKeys.ts:53-57` `parts.bySystem(systemId)` yalnızca system ID içeriyor. CP2 planı cascade key’lerinde facility/system kimliklerinin birlikte bulunmasını istiyor. UUID’ler global olsa da facility switch, tenant/session değişimi ve cache hydration sınırlarında bu key ayrımı explicit değil. `byFacilityResponsibility` doğru facility key’ini kullanıyor; maintenance/work-order consumer’ları kullanmıyor.

### P2-3 — Inactive facility’ler cascade seçeneklerinde kalabiliyor

`backend/src/routes/facilities.ts:62-72` listesi `isActive:true` istemiyor; `backend/src/routes/systems.ts:22-32` admin path’inde system’ın facility’sini active/deleted predicate’iyle sınırlandırmıyor. Maintenance UI facilities listesinden inactive facility seçebiliyor, ardından systems endpoint’i active assignment predicate’i nedeniyle 403/boş sonuç döndürebiliyor. Bu, “parça görünmüyor” şikâyetini gerçek erişim hatasından ayırmayı zorlaştırıyor.

### P2-4 — BOM/maintenance doğrudan tüketim kabul kriteri netleştirilmeli

Mevcut tasarımda stock mutasyonu yalnızca explicit work-order material command’ı ile yapılıyor; maintenance approval’ın BOM’dan otomatik düşüm yapmaması doğru şekilde duplicate deduction’ı önlüyor. Ancak kullanıcı beklentisi “bakım kaydında/BOM’da 2 buji seçince stok otomatik düşsün” ise bu davranış henüz UI’da yok: `WorkOrderMaterials` facility’deki inventory item’larını manuel listeliyor, selected part’ın BOM’unu öneri/filtre olarak kullanmıyor. Bu bir güvenlik defect’i değil, kabul kriteri kararı gerektiren ürün boşluğudur.

## P2 olmayan ama release kapısını kapatan kanıt eksikleri

1. CP2 planında Task 14 Step 1–4 (empty DB migration, production-shaped fixture + fingerprint karşılaştırması, önceki app smoke, protected-file diff) unchecked durumda. Bu review’de production/disposable DB’ye yazma yapılmadı; bu nedenle iki kez migration rehearsal için yeni kanıt üretilmedi.
2. CP2 planındaki Task 4–9 checkbox’ları da implementasyon commit’leri mevcut olmasına rağmen güncellenmemiş. Bu, kod defect’i değil fakat checkpoint audit trail’inin “tamamlandı” demesine izin vermeyen dokümantasyon/evidence borcudur.
3. Task 15’in literal zero-warning taraması geçerli değil: full backend test çıkışında `.env` yok mesajları ve testlerin tetiklediği beklenen `warn` logları (SQL injection test, `SECRET_ENCRYPTION_KEY` yok, SMTP yok) görülüyor. Test/build/lint yeşil olsa da “hiç sarı uyarı yok” hedefi için test log policy’si veya environment fixture ayrıca ele alınmalı.
4. Bu worktree’de `DIRECT_URL` bulunmadığı için `prisma migrate status` canlı migration kontrolü `P1012` ile çalışmadı. Bu, migration’ın bozuk olduğunun kanıtı değildir; yalnızca bu review koşusunda DB migration durumunun doğrulanamadığını gösterir.

## GREEN kanıtı

### Facility cascade / component visibility

- Backend CP2-A focused: **8 files, 238 tests passed** (`parts`, `bom`, `maintenance`, `maintenanceService`, `workOrderService`, `auth`, `simpleRoutes`, `workOrderMaterialService`).
- Frontend cascade/inventory focused: **7 files, 179 tests passed** (`Maintenance`, `WorkOrderCreateModal`, `SetupChecklist`, `PersonnelResponsibilities`, `FacilityDetail`, `queryKeys`, `Inventory`).
- Full backend: **122 files passed, 1 skipped; 2,853 passed, 37 skipped**.
- Full frontend: **95 files passed; 2,091 passed**.

### Inventory scope / command contract

- Inventory scope + migration contract focused: **5 files, 129 tests passed** (`inventoryScopeService`, `inventory`, `inventoryService`, migration/schema contracts).
- Downstream reader/writer/seed focused: **10 files, 333 tests passed**.
- Backend/frontend `tsc --noEmit`, targeted and full lint with `--max-warnings=0`, frontend build, i18n leak/parity, raw-SQL scope, upsert scope ve `git diff --check`: PASS.
- Work-order consume/return için PG16 disposable rehearsal ve same-key replay/CAS kanıtı mevcut: `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`. Bu kanıt bounded CP3 material path’ini GREEN yapar; CP2 Task 14 migration fixture rehearsal’ının yerine geçmez.

## Review sınırı ve önerilen kapanış sırası

Bu rapor source edit/commit yapmadan hazırlanmıştır. Önce P1-1/P1-2/P1-3/P1-4 için failing hostile tests eklenip scope helper’ları ortaklaştırılmalı; sonra P2 UI/cache/inactive-facility düzeltmeleri yapılmalı. Son olarak CP2 Task 14 migration rehearsal iki kez ve Task 15 zero-warning policy ile tekrar koşturulmadan CP2 “tamamen kapandı” olarak işaretlenmemeli.
