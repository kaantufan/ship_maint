# GAP-V8-001 — Facility-Local Assets Scope Plan

- **Priority:** P0 / facility-isolation ship blocker
- **State:** `CODE_CONFIRMED`, `RUNTIME_UNREPRODUCED`, `DECISION_REQUIRED`
- **Accountable plan owner:** Adoption Workflow Engineer
- **Integration owner:** Backend Integration Architect
- **Required reviewers:** Maritime Domain Architect, Security/Delivery Architect, Customer Researcher
- **Stop code:** `ASSET_HIERARCHY_SCOPE_UNRESOLVED`

## 1. User outcome

Üst başlıktaki tesis seçici top-level operasyon bağlamını seçer. `Varlıklar` altında kullanıcı başka top-level tesisleri tekrar görmez; yalnız seçili tesisin içindeki operasyonel hiyerarşiyi ve varlıkları görür. Başka bir top-level tesise geçiş yalnız üst seçiciden yapılır.

Mevcut şemaya göre varsayılan hiyerarşi:

```text
Company
  -> Facility (vessel / plant / site / property)
      -> System (system / production line / unit / zone)
          -> Part (equipment / component / asset)
```

Bu plan gerçek bir recursive sub-facility modelini varsaymaz. Kullanıcı gözlemindeki “ufak tesisler” mevcut `System` kayıtlarıysa şema değişikliği yapılmaz. Gerçek nested location gerekiyorsa ayrı bir `LocationNode/AssetNode` RFC'si gerekir; doğrudan `Facility.parentId` eklemek kabul edilmiş çözüm değildir.

## 2. Statik olarak kesinleşen mevcut durum

1. `frontend/src/services/client.ts` seçili facility ID'sini normal API çağrılarına `X-Facility-ID` olarak ekliyor.
2. `backend/src/middleware/facilityResolver.ts` bu başlığı doğrulayıp `req.facility` oluşturuyor.
3. `/api/fleet` route'u resolver ve facility feature gate arkasında mount ediliyor; ancak `backend/src/routes/fleet.ts` handler'ları `req.facility` değerini veri filtresi olarak kullanmıyor.
4. `FleetDashboard` current facility'yi query key'e katmıyor ve bütün dönen facility kartlarını çiziyor. A -> B geçişi aynı React Query cache kaydını yeniden kullanabilir.
5. `/fleet/health-scores` ve `/fleet/comparison` backend cache anahtarları selected facility ve actor-assignment fingerprint'i taşımıyor. Aynı tenant içinde geniş yetkili bir aktörün cache sonucu daha dar yetkili aktöre taşınabilir.
6. `getAccessibleFacilityIds()` global Prisma kullanıyor; bu tenant-scoped Prisma invariant'ına aykırı.
7. Fleet overview içindeki bazı part, certificate, survey ve work-order sayımları seçili/erişilebilir facility filtresi taşımıyor.
8. `Facilities` ekranı ve `GET /api/facilities` bilinçli olarak tenant-wide top-level facility kataloğudur. Bu endpoint'i seçili facility'ye filtrelemek üst switcher, `MyFacilities` ve admin portfolio yönetimini bozar.
9. Prisma'da recursive Facility yoktur; mevcut çocuk ilişki `Facility.systems`, alt ilişki `System.parts` şeklindedir.

Bu maddeler code-confirmed'dır. Cache üzerinden gerçek veri açığı ve kullanıcının birebir runtime akışı henüz kontrollü kırmızı testle doğrulanmamıştır.

## 3. Açık kararlar ve yanlışlanabilir hipotezler

### D1 — “Ufak tesis” hangi domain nesnesi?

Önerilen karar: mevcut `System` ve `Part` hiyerarşisi. Yanlışlama ölçütü: gerçek müşteri örnekleri sistem/hat/bölge ile ifade edilemiyor ve bağımsız lifecycle, atama veya mevzuat sınırı gerektiriyorsa nested location RFC'si açılır.

### D2 — Tenant-wide portfolio görünümü korunacak mı?

Önerilen karar: evet, fakat facility-local `Varlıklar` menüsünden ayrılır. `My Facilities`/admin portfolio top-level facility seçme ve yönetme yüzeyi olur. Gerçek “Fleet Overview” kalacaksa açıkça cross-facility analytics diye adlandırılır ve ayrı capability ile yetkilendirilir.

### H1 — Görsel semptom frontend cache ve global katalog sözleşmesinden geliyor

Fixture'ta A seçiliyken tenant katalog A+B, A'nın sistemleri Engine Room+Deck, B'nin sistemi Line B olsun. Mevcut ekran B kartını da gösteriyorsa hipotez desteklenir; yalnız A child'ları görünüyorsa yanlışlanır.

### H2 — Backend seçili context'i yalnız feature gate için kullanıyor

Cache temizken `X-Facility-ID=A` ve `X-Facility-ID=B` ile fleet istekleri aynı top-level facility setini döndürürse desteklenir. Sonuçlar facility-local ve ayrık ise yanlışlanır.

### H3 — Cache actor/facility sınırını aşabiliyor

Aynı tenant'ta admin -> technician ve technician -> admin sıralı isteklerinde ikinci aktör ilk aktörün kapsamını alırsa risk doğrulanır. Her sonuç selected+authorized facility fingerprint'iyle ayrılıyorsa yanlışlanır.

### H4 — URL ve header selection split-brain üretebiliyor

Global A seçiliyken `/facilities/B` deep-link'i B datasını açıp header'ı A bırakırsa desteklenir. Route erişim doğrulamasından sonra store B'ye deterministik senkronlanır veya istek reddedilirse yanlışlanır.

## 4. Hedef ürün sözleşmesi

- Top selector yalnız erişilebilir top-level `Facility` kayıtlarını gösterir.
- Facility-local Assets route'u selected facility olmadan tenant-wide fallback yapmaz; fail-closed seçim ekranı gösterir.
- Yerel liste `System -> Part` hiyerarşisini sektör terminolojisiyle sunar.
- A -> B geçişinde query key, request context, başlık, terminoloji, empty state ve mutation parent'ı aynı facility ID'ye atomik geçer.
- Önceki facility response'u yeni facility ekranında kısa süreli dahi görünmez.
- Bütün child read/write işlemleri path/query/body/header facility uyuşmasını server-side doğrular.
- Tenant-wide portfolio route'u facility-local route'tan isim, capability, breadcrumb ve bilgi mimarisiyle ayrılır.
- Backend error'ları standart `{ "error": { "code", "message" } }` kontratını kullanır.
- UI metinleri 11 locale parity ve sector terminology kontratından geçer.

## 5. Planlanan çalışma paketleri

### A. Red-capable feedback loop

Yeni veya genişletilecek testler:

- `frontend/src/pages/Facilities.test.tsx`: `scopes Assets to the globally selected facility hierarchy`
- yeni `frontend/src/pages/FleetDashboard.test.tsx`: A+B fixture'ında yalnız A system/part sonuçları
- yeni `backend/src/routes/fleet.test.ts`: request facility, role/assignment ve cache-order matrisi
- `backend/src/routes/facilities.test.ts`: global catalog davranışının korunması
- `frontend/src/pages/FacilityDetail.test.tsx`: URL/store split-brain kararı

Dar komutlar:

```bash
npm --prefix frontend test -- src/pages/Facilities.test.tsx -t "scopes Assets to the globally selected facility hierarchy"
npm --prefix frontend test -- src/pages/FleetDashboard.test.tsx
npm --prefix backend test -- src/routes/fleet.test.ts
```

Mevcut incelemede Facilities testi ürün assertion'ına ulaşmadan Vitest/esbuild startup hatasıyla durdu. Bu nedenle Phase 1 tamamlandı veya runtime kök neden doğrulandı denemez; implementasyon turunun ilk işi harness'i yeşil başlatıp yeni assertion'ı gerçekten kırmızı görmektir.

### B. Domain ve bilgi mimarisi kararı

- Kullanıcıdan üç gerçek “ufak tesis” örneği al ve bunları `System`, `Part`, `Space/Location` seçeneklerine kör sınıflandır.
- Maritime `Vessel -> System/Space -> Equipment`, Manufacturing `Plant -> Line -> Machine`, Facility Management `Property -> Zone -> Equipment` eşlemesini tek RFC'de göster.
- `/facilities`, `/my-facilities`, `/fleet` ve önerilen facility-local destination için tek sorumluluk matrisi çıkar.
- Default kararı `Facility -> System -> Part` olarak imzala veya recursive location için gerekçeli ayrı RFC aç.
- G4, bu karar imzalanmadan geçmez.

### C. Backend scope ve cache hardening

- `backend/src/routes/fleet.ts` içindeki global Prisma kullanımını kaldır; yalnız tenant-scoped client kullan.
- Selected facility'yi `req.facility.id` üzerinden zorunlu hale getir; body/query override ile genişleme olmasın.
- Overview, system health, alerts ve comparison sorgularının her birine explicit facility constraint ekle.
- Cache key'e company + selected facility + authorization/assignment epoch + endpoint version ekle veya doğru partition kanıtlanana kadar cache'i kapat.
- Feature gate'in seçili facility üzerinden açılıp başka sektör facility'lerini aggregate etmesini engelle.
- Global portfolio aggregation gerekiyorsa farklı route/capability/service oluştur; local route içinde `all` fallback bırakma.
- Scope mismatch, inactive/deleted facility ve unauthorized deep-link için fail-closed error contract ekle.

### D. Frontend scope ve navigation

- `currentFacilityId` bütün facility-local query key'lerin zorunlu parçası olsun.
- API service fonksiyonları facility context'i explicit argüman olarak alsın; yalnız interceptor'a güvenmesin.
- `enabled: Boolean(currentFacilityId)` kullan; seçim yokken data fetch yapma.
- Switch sırasında eski request'i cancel et veya response identity check ile discard et.
- Assets ekranında local system/part listesi göster; top-level facility kartlarını kaldır.
- `/facilities` portfolio yönetimini Assets grubundan çıkar veya açık tenant-wide etiket/capability ile ayır.
- Empty/loading/error metinlerine seçili facility adını ekle; hardcoded fallback kopyalarını 11 locale'a taşı.

### E. Mutation ve offline sınırı

- Child create/update/delete'de canonical parent facility server tarafından türetilsin ve mismatch reddedilsin.
- Optimistic/offline kayıtlar company + facility + principal + auth-version ile partition edilsin.
- Facility değişince bekleyen mutation'lar sessizce yeni facility'ye taşınmasın.
- Inactive/deleted/revoked facility state'i store ve local cache'i temizlesin.

### F. Rollout ve gözlemlenebilirlik

- Yeni facility-local route'u feature flag/cohort ile aç; tenant-wide route'u aynı URL altında davranış değiştirerek sürprizli biçimde dönüştürme.
- Metric'ler: cross-facility response assertion failure, facility mismatch 4xx, switch latency, stale-response discard, empty-state rate.
- Rollback local route'u kapatabilir; cache schema/version geri alınmaz ve eski geniş cache yeniden kullanılmaz.
- Dual route döneminde mutation yalnız tek canonical endpoint'ten yazılır.

## 6. Gelecekteki kesin dosya yüzeyi

Çok olası:

- `frontend/src/pages/Facilities.tsx` ve testi
- `frontend/src/pages/FacilityDetail.tsx` ve testi
- `frontend/src/pages/FleetDashboard.tsx` ve yeni testi
- `frontend/src/components/FacilitySwitcher.tsx`
- `frontend/src/config/capabilityRegistry.ts`
- `frontend/src/config/sidebarRegistry.ts`
- `frontend/src/services/queryKeys.ts`
- `frontend/src/services/api/facilities.ts`
- `frontend/src/services/api/dashboard.ts`
- `backend/src/routes/fleet.ts` ve yeni testi
- `backend/src/routes/facilities.ts` ve testi
- `backend/src/routes/systems.ts`
- yeni `backend/src/services/facilityScopeService.ts`
- 11 locale JSON dosyası ve i18n parity kontrolleri

Yalnız recursive location kararı çıkarsa:

- `backend/prisma/schema.prisma`
- baseline'a dokunmadan yeni migration
- shared domain types, import/export, assignment inheritance ve offline partition testleri

## 7. Kabul matrisi

| Senaryo | Zorunlu sonuç |
|---|---|
| Admin, A+B mevcut | Selector A+B; Assets yalnız seçili facility child'ları |
| Manager, A+B atanmış | Aynı davranış, local data selected ID ile ayrık |
| Technician yalnız A | B URL/header/query denemesi fail-closed |
| Maritime A + Manufacturing B | Veri ve terminoloji aynı selected facility'den |
| A boş | Yalnız A bağlamlı empty state |
| A inactive/deleted | Selection temizlenir; geniş fallback yok |
| A -> B hızlı geçiş | A response'u B ekranına yazılamaz |
| Deep-link B, store A | İmzalı karara göre senkron veya reddetme; split-brain yok |
| Admin cache sonra technician | Technician geniş sonucu alamaz |
| Technician cache sonra admin | Admin yanlış dar sonucu reuse etmez |
| Child mutation | Path/body/header/parent aynı facility; mismatch reddedilir |
| Refresh/multi-tab | Persisted seçim live assignment listesiyle yeniden doğrulanır |

## 8. Gate disposition

- G1: kullanıcı raporu `UNREPRODUCED_USER_EVIDENCE` olarak ve bu dosyanın hash'iyle kaydedilir.
- G3: selector -> terminology -> query -> middleware -> route -> schema zinciri current truth olarak dondurulur.
- G4: hierarchy/route kararı, Security review ve cache risk disposition'ı olmadan kapalıdır.
- G5: exact-file implementation, red tests, rollout, observability ve rollback yolu olmadan kapalıdır.
- Uygulama yetkisi: G7 plan onayı ayrıca gerçekleşse bile ayrı insan implementasyon talimatına kadar kapalıdır.
