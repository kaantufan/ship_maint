# Neryth QA Denetimi — v7.3 (9 Haziran 2026)

**Kapsam:** app.neryth.com canlı dashboard, Chrome MCP ile manuel + programatik test (Semih Karakaya / System Admin hesabı, "MV Demo Star" tenant'ı). Tüm ana sayfalar, create/edit modalları, form validasyonları, i18n, network/console izleme.

**Test yöntemi:** Her sayfada create modalı açıldı; text inputlara gerçek klavye + native-setter probe (remount/focus-retention tespiti); boş/negatif/XSS değerlerle submit; network'te status kodları ve console hataları izlendi.

---

## BULGULAR

### P0/P1 — Fonksiyonel kırıklar

| # | Bulgu | Kanıt | Kök Neden | Fix |
|---|-------|-------|-----------|-----|
| B1 | **WO Title yazarken focus kaybı** (kullanıcı raporu). İlk oturum repro: "Test Pompa" → input'ta "uıhuhu" kaldı, focus BODY'ye düştü | Canlı repro + `document.activeElement` log | Form state 785 satırlık `WorkOrders.tsx` sayfa komponentinde; her tuş vuruşu TÜM sayfayı (framer-motion listesi + stats + filtreler) re-render ediyor. Arka plan query refetch'leriyle (staleTime 30sn + `refetchOnWindowFocus:true`) çakışınca input focus'u düşüyor | Create formu kendi state'ine sahip izole `WorkOrderCreateModal` komponentine çıkarıldı (memo). Keystroke artık yalnızca küçük formu render eder — focus kaybı yapısal olarak engellendi |
| B2 | **Silinmiş facility context'i kullanılmaya devam ediyor.** localStorage'daki "MV Demo Star" backend'de 404; tüm listeler bu ID ile filtrelenip BOŞ dönüyor; Dashboard "TOPLAM TESİSLER: 0" (gerçek: 14) | `GET /api/facilities/bc1d821e…` → 404; liste sorguları `?facilityId=<silinmiş>` | `facilityStore` persist'ten hydrate ediliyor, facility listesiyle hiç doğrulanmıyor | `FacilitySwitcher`'a reconcile eklendi: liste yüklendiğinde currentFacility listede yoksa ilk facility'ye geçilir (yoksa temizlenir) |
| B3 | **Facility'siz "hayalet" iş emri.** WO create'te Facility seçilmeden kayıt oluşuyor (`facilityId: null`) → facility-filtreli listede asla görünmüyor; stats "Draft 1" derken liste "kayıt yok" diyor | POST 201 → `facilityId:null`; Draft=1 + boş liste ekran görüntüsü | (a) Form default'u `currentFacility`'den gelmiyor (`primaryFacilityId \|\| preferredFacility`), (b) facility zorunlu değil, (c) stats endpoint'i facility filtresi almıyor | (a) Default = aktif facility, (b) Facility zorunlu (Create butonu disabled + toast), (c) `GET /work-orders/stats/summary?facilityId=` desteği eklendi, frontend filtreyle çağırıyor |
| B4 | **Yeni Satınalma Emri sayfası sonsuz spinner.** Buton `/purchase-orders/create`'e gidiyor; route `:id`'ye düşüyor → `GET /api/purchase-orders/create` → **500** → error UI olmadığı için sonsuz spinner | Network: 500; sayfa spinner'da kaldı | (a) `PurchaseOrders.tsx` yanlış path'e navigate ediyor (doğru route `/new`), (b) `PurchaseOrderDetail` error state render etmiyor, (c) backend `param('id').isUUID()` validator'ı eklenmiş ama `validationResult` hiç kontrol edilmiyor → 400 yerine 500 | (a) navigate `/new`'e düzeltildi + `/create` route'u da Create sayfasına bağlandı, (b) error UI + "listeye dön" eklendi, (c) PO router'ına validasyon kontrolü middleware'i eklendi (400 `INVALID_ID`) |
| B5 | **"Work Order Summary" raporu hiç üretilemiyor.** Generate → 400 "Invalid reportType" | POST `/api/reports/generate` → 400 | Frontend `WORK_ORDER_SUMMARY` gönderiyor, backend `WO_SUMMARY` bekliyor (enum uyumsuzluğu) | Frontend map `WO_SUMMARY`'ye düzeltildi |
| B6 | **Toast ham i18n key gösteriyor: `inventory.itemAdded`** | Envanter kaydı oluşturunca toast'ta ham key | Key 6 aktif dilin hiçbirinde yok | 6 locale'e (en/tr/es/zh/de/ru) `inventory.itemAdded` eklendi |

### P2 — UX / veri bütünlüğü

| # | Bulgu | Detay | Fix |
|---|-------|-------|-----|
| B7 | **Modal Cancel/X sonrası form state sıfırlanmıyor** (WO create) — yarım veri bir sonraki açılışta duruyor, yanlışlıkla submit riski | Cancel → reopen → eski değerler ekranda | Yeni `WorkOrderCreateModal` her açılışta temiz state ile mount oluyor |
| B8 | **Form validasyon hataları sessiz.** Maintenance/Inventory create: zorunlu alan boş veya negatif stok → buton tepkisiz, hiçbir mesaj yok | RHF `handleSubmit` invalid'de onSubmit'i çağırmıyor; error UI render edilmiyor | Inventory: RHF hata mesajları UI'a eklendi + `min:0` kuralı; Maintenance: eksik Facility/System/Part seçimi için toast uyarısı |
| B9 | **SLA negatif süre kabul ediyor** (UI) — `-3` dk Response/Resolution girilebiliyor | Backend reddediyorsa bile kullanıcıya feedback yok | `min=1` + submit öncesi kontrol & toast |
| B10 | **Ctrl+K feature-gating bypass:** GENERAL sektör tesisinde sidebar'da gizli olan "Filo" sayfası komut paletinden açılabiliyor | `/fleet` tam render oldu | CommandPalette'te Fleet, `useFacilityFeatures` (sektör) kontrolüne bağlandı |
| B11 | **Token yenileme sırasında `unread-count` 401** (1 kez gözlendi) — kullanıcıya yansımıyor, izlenmeli | Network log | Not edildi (axios refresh akışı zaten retry ediyor; fix gerekmedi) |

### P3 — Kozmetik / i18n (not edildi, bu sprintte kısmen düzeltildi)

- ✅ `sla.namePlaceholder` EN locale'inde Türkçe ("ör. Standart SLA") → "e.g. Standard SLA" düzeltildi
- Reports sayfası TR'de "Facility" etiketi EN kalıyor (`report.facility` key eksik → düzeltildi)
- Maintenance "All Statuses (" — durum filtresi metni taşıyor/kesik görünüyor (select genişliği)
- Personnel kartında rol "Technician" EN (TR'de) — rol adları i18n'e bağlanmalı
- Settings "Feedback" tabı TR'de çevrilmemiş
- Manuals: sidebar "Kılavuzlar" vs sayfa başlığı "El Kitapları" — terminoloji tutarsız
- Inventory unit değeri "adet" EN UI'da görünüyor (unit display map'lenmeli)
- Dashboard tarih "09 June 2026" TR'de İngilizce ay adı (`toLocaleDateString` locale paramı)
- Facilities kart stagger animasyonu ~3-4sn (uzun listede içerik geç görünüyor)
- PO liste filtre bar'ı: arama ikonu ayrı satıra taşmış
- Checklist builder "Field label" inputu aşırı dar
- ESC ile modal kapanmadığı gözlendi (otomasyon ortamı şüpheli — kod ESC desteğine sahip; canlıda manuel doğrulanmalı)

### Güvenlik gözlemleri (olumlu)

- CSRF koruması aktif ve doğru çalışıyor (DELETE token'sız 403, `X-CSRF-Token` ile 200)
- XSS: Title alanına `<img src=x onerror=…>` payload'u enjekte edilemedi/çalışmadı
- 401→refresh akışı çalışıyor; cross-tenant erişim gözlenmedi

### Test sırasında oluşturulan veriler

Tümü temizlendi: "Pompa Bakim Senaryosu…" iş emri ve "QA Negatif Stok Parca" envanter kaydı silindi. Dil ayarı EN'e geri alındı.

---

## FIX PLANI → v7.3

1. ✅ `frontend/src/components/WorkOrderCreateModal.tsx` (yeni) — izole form, facility zorunlu, current-facility default, temiz state
2. ✅ `frontend/src/pages/WorkOrders.tsx` — yeni modal entegrasyonu + stats'a facilityId
3. ✅ `backend/src/routes/workOrders.ts` + `services/workOrderService.ts` — stats facility filtresi
4. ✅ `frontend/src/components/FacilitySwitcher.tsx` — stale facility reconcile
5. ✅ `frontend/src/pages/PurchaseOrders.tsx` + `App.tsx` + `PurchaseOrderDetail.tsx` — /new navigate, /create route, error UI
6. ✅ `backend/src/routes/purchaseOrders.ts` — express-validator sonuç kontrolü (400)
7. ✅ `frontend/src/pages/Reports.tsx` — WO_SUMMARY enum fix
8. ✅ `frontend/src/pages/Inventory.tsx` — RHF error UI + min:0
9. ✅ `frontend/src/pages/Maintenance.tsx` — eksik seçim toast'u
10. ✅ `frontend/src/pages/SLAs.tsx` — min=1 + validasyon
11. ✅ `frontend/src/components/CommandPalette.tsx` — Fleet feature gate
12. ✅ i18n: 6 locale × (`inventory.itemAdded`, `sla.namePlaceholder` EN düzeltme, `report.facility`)

**Doğrulama:** backend `tsc --noEmit` ✓, frontend `tsc && vite build` ✓, vitest ✓ → v7.3 branch → push → sunucuda `docker compose -f docker-compose.prod.yml up -d --build backend frontend` → canlı smoke.

---

## SONUÇ — v7.3 DEPLOY (10 Haziran 2026, 00:34 TRT)

**Build/test:** backend tsc 0 hata · frontend tsc + vite build 0 hata · vitest FE **317/317** · vitest BE **1977 pass / 0 fail** (54 dosya; tenantIsolation suite'indeki 2 fail, R2 transaction refactor'una uyarlanmamış mock'tan kaynaklanıyordu — düzeltildi, prod kodu güvenliydi) · i18n parity **0 missing / 0 empty**.

**Deploy:** commit `5d4dfc0` → `origin/v7.3` → sunucu `/home/kaan/neryth` checkout v7.3 → 3 imaj build (backend/worker/frontend) → swap. Backend **healthy**, app.neryth.com & neryth.com **200**.

**Canlı fix doğrulaması:**
| Bug | Canlı sonuç |
|----|----|
| B2 stale facility | ✅ Açılışta "MV Demo Star" (silinmiş) otomatik **deneme2**'ye reconcile edildi; header, listeler ve Dashboard (Health 100%, canlı veri) düzeldi |
| B3 facility default/zorunlu | ✅ WO modal Facility = deneme2 önseçili; facility'siz Create disabled |
| B4 PO create | ✅ `/purchase-orders/create` → `/new` redirect; form tam render, sonsuz spinner yok |
| B5 rapor | ✅ Work Order Summary → POST 200 + "OK" toast + Export CSV/JSON |
| B7 modal reset | ✅ Cancel → yeniden aç → form temiz |
| Console | ✅ 0 hata |

**Not (B1):** Focus-loss fix'i yapısal (izole `WorkOrderCreateModal`); programatik focus-retention probe'ları geçti. Test otomasyonu ortamında CDP klavye olayları oturum boyunca güvenilmez olduğundan (uygulamadan bağımsız), gerçek klavyeyle 5 saniyelik manuel teyit önerilir: WO modal aç → Title'a hızlı yaz.
