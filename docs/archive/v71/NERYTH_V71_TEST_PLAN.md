# Neryth V7.1 — Test & QA Planı
**Hedef:** Sektör-aware UI implementasyonu sonrası **0 regresyon, 0 i18n leak, 0 backend mismatch** garantisi.

---

## 1. Test Hesabı & Seed Data

### 1.1 Test kullanıcısı
- **kullanıcı:** `semihkarakaya47@gmail.com` (Sistem Yöneticisi)
- **şifre:** `Semocing123!`

### 1.2 Yeni seed: `backend/prisma/seed-sectors.ts`
Her sektörden 1 tesis oluşturup test kullanıcısına atayan script:

```ts
const SECTORS = [
  'DEFAULT','MARITIME','AVIATION','MANUFACTURING','FACILITY_MANAGEMENT',
  'TRANSPORTATION','ENERGY','TELECOMMUNICATIONS','AGRICULTURE','CONSTRUCTION','WATER_WASTEWATER'
];
for (const s of SECTORS) {
  await prisma.facility.upsert({
    where: { identifier_companyId: { identifier: `TEST-${s}`, companyId } },
    update: {},
    create: {
      identifier: `TEST-${s}`,
      name: `Test ${s.charAt(0)+s.slice(1).toLowerCase()}`,
      sector: s,
      companyId,
      assignments: { create: { userId: semihUserId, role: 'TECHNICIAN' } }
    }
  });
}
```

Komut: `npx prisma db seed -- --file ./backend/prisma/seed-sectors.ts`

---

## 2. Otomatize Testler

### 2.1 Vitest Unit Tests

#### `useTerminology.test.tsx` — genişletme
- 11 sektör × 11 anahtar lookup
- Locale fallback: TR → EN → DEFAULT_TERMINOLOGY
- User terminology override (en yüksek öncelik)
- Eksik sector key → EN fallback'e düşer

#### `sidebarRegistry.test.ts`
- Her sektör için doğru item set (matriksten türetilir)
- `requiresFeature` ile gizleme
- `pinnedFor` sıralama doğruluğu

#### `dashboardWidgetRegistry.test.ts`
- Her sektör için widget set
- Mock data flag respekti

### 2.2 Vitest Snapshot Tests — `__tests__/sector-snapshot.test.tsx`

```ts
describe.each(SECTORS)('Sector %s', (sector) => {
  it('renders sidebar with correct items', () => {
    setupSectorContext(sector);
    const { container } = render(<Layout />);
    expect(container).toMatchSnapshot();
  });
  it('renders dashboard with correct widgets', () => {
    setupSectorContext(sector);
    const { container } = render(<Dashboard />);
    expect(container).toMatchSnapshot();
  });
});
```

11 × 2 = 22 snapshot. İlk run'da onaylanır, sonraki PR'larda diff alarmı.

### 2.3 Backend integration tests — `backend/src/__tests__/integration/dashboard-sector.test.ts`

- 11 sektör × `/api/dashboard/stats` response yapısı
- KPI array length, label_key valid, sectorSpecific bool
- Geriye uyumluluk: `?legacy=true` flat response döner
- `facilityResolver` middleware'in sector'ı doğru çıkarması

### 2.4 i18n Leak Guard — `scripts/i18n-leak-check.js`

```js
const FORBIDDEN_LITERALS = [
  /['"`]Filo['"`]/i,        // hardcoded TR
  /['"`]Gemi['"`]/i,
  /['"`]Vessel['"`]/i,
  /['"`]Fleet['"`]/,         // hardcoded EN
  // ... v.s.
];
const FORBIDDEN_KEYS = [
  "t('dashboard.fleetOverview')",
  "t('dashboard.totalVessels')",
  "t('dashboard.fleetHealth')",
  "t('nav.fleet')",
];
```

Tüm `frontend/src/**/*.{ts,tsx}` dosyalarını tara. CI script.

---

## 3. Manuel E2E Senaryosu

### 3.1 Çoklu sektör akışı (Semih hesabı)

| Adım | Yapılacak | Beklenen Sonuç |
|---|---|---|
| 1 | `app.neryth.com/login` → giriş | Dashboard açılır, son seçili tesis (Manufacturing) ile |
| 2 | FacilitySwitcher tıkla | 11 test tesisi + "gemi değil" listelenir, sektör badge'leri doğru |
| 3 | "Test Maritime" seç | H1: "Filo Genel Görünümü", KPI: "Toplam Gemi", sidebar: Filo + Sertifikalar pinned, /facilities gizli |
| 4 | "Test Aviation" seç | H1: "Filo Genel Görünümü" (Aviation context), KPI: "Toplam Uçak", Tasks/Görevler |
| 5 | "Test Manufacturing" seç | H1: "Fabrikalar Genel Görünümü", KPI: "Toplam Fabrika" + "OEE %", sidebar: Fabrikalar + OEEDashboard widget |
| 6 | "Test Energy" seç | H1: "Santraller Genel Görünümü", KPI: "Toplam Santral" + "Şebeke Uptime", Uyumluluk pinned |
| 7 | "Test Telecom" seç | H1: "Sahalar Genel Görünümü", KPI: "Toplam Saha" + "Ağ Uptime", "Talepler" terimi (workOrder yerine) |
| 8 | "Test Agriculture" seç | H1: "Çiftlikler", KPI: "Toplam Çiftlik" + "Mevsimsel Görev", SeasonalTaskBoard widget |
| 9 | "Test Construction" seç | H1: "Şantiyeler", KPI: "Toplam Şantiye", ProjectMilestones widget |
| 10 | "Test Water" seç | H1: "Tesisler Genel Görünümü", KPI: "Toplam Tesis" + "Süreç Uptime", Uyumluluk pinned |
| 11 | "Test Transportation" seç | H1: "Filo" (TRANSPORTATION), KPI: "Toplam Araç", Servis Emirleri |
| 12 | "Test Facility Management" seç | H1: "Binalar", KPI: "Toplam Bina", Talepler |
| 13 | "Test Default" seç | H1: "Tesisler", generic KPI'lar, hiçbir sektör-özel widget yok |

### 3.2 Sayfa kontrol listesi (her sektör için)

Her sektör seçili durumda **şu sayfalar**: `/`, `/work-orders`, `/maintenance`, `/inventory`, `/facilities`, `/personnel`, `/reports`, `/settings`. Hardcoded "Filo/Gemi/Vessel/Maritime" görürsen FAIL.

### 3.3 Çoklu kullanıcı çoklu tesis senaryosu (kullanıcı talep etti)

Senaryo: Bir kullanıcı 4 farklı sektörde tesise atanmış: Telecommunications, Agriculture, Energy, Maritime.

- Maritime tesisinden Agriculture tesisine geçer:
  - Sidebar: Filo gizlenir → Çiftlikler eklenir
  - Sertifikalar gizlenir
  - Dashboard: CertificatesExpiring kaldırılır → SeasonalTaskBoard eklenir
  - Tüm KPI'lar maritime'dan agri'ye çevrilir
  - URL aynı kalır (Dashboard'daysa Dashboard'da kalır)

**Veri izolasyonu**: Maritime'daki work-order'lar Agriculture switch'inde görünmez (facility-scoped query). Bunu da test et.

---

## 4. Performans & Edge Cases

### 4.1 Sektör değişimi gecikmesi
- React Query cache key'i `[..., facilityId, sector]` olmalı
- Switch sonrası background refetch süresi < 500ms hedef
- Skeleton state kullanılmalı; ekran "flash of stale data" göstermesin

### 4.2 LocalStorage cache
- `facility-storage` zustand persist'i bozulursa (tip değişikliği)
- v7.1'de migrasyon: `currentFacility.sector` field'ı yoksa DEFAULT atan
- `currentFacility = null` durumunda Dashboard "tesis seçin" prompt'u göstermeli (mevcut)

### 4.3 Sektör enum mismatch
- Kullanıcı Healthcare/Hospitality (V5'te kaldırılmış) tesisi varsa
- migration `data-migration.ts`'te zaten DEFAULT'a çevriliyor mu? Doğrula
- Yoksa migration script ekle

---

## 5. Cross-Browser & Mobile

### 5.1 Browser matrisi
| Browser | OS | Test edilecek |
|---|---|---|
| Chrome 138+ | Win11 | Ana akış (zorunlu) |
| Edge | Win11 | Smoke (zorunlu) |
| Safari 17+ | macOS | Smoke |
| Firefox | Win11 | Smoke |

### 5.2 Mobile (responsive)
- 375×812 (iPhone SE) — Sidebar drawer modunda
- 768×1024 (iPad) — Tablet layout
- BottomNav sektör-aware: matrise göre 4 quick item

---

## 6. Lighthouse & Accessibility

- Dashboard Lighthouse Performance ≥ 80, A11y ≥ 90
- WCAG 2.1 AA renk kontrastı: KPI değerleri okunabilir (büyük rakam + label)
- Sidebar keyboard navigation: Tab → Item, Enter → navigate
- Screen reader: "fabrika" yerine "Plant" okumalı (lang attribute doğru)

---

## 7. Production Smoke (post-deploy)

```bash
# Server tarafı
ssh kaan@86.105.4.3
cd /home/kaan/neryth
git fetch
git checkout v7.1
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f backend frontend | grep -iE "error|warn"

# Smoke kontrolü
curl -s https://app.neryth.com -o /dev/null -w "%{http_code}\n"   # 200
curl -s https://app.neryth.com/api/health                         # OK
```

E2E manual smoke (Chrome): yukarıdaki 13 adımlık akış prod'da tekrar.

---

## 8. Kabul Kriterleri (final)

V7.1 ship için zorunlu:

- [ ] 11 sektör × 22 snapshot test geçer
- [ ] Backend integration test 11 sektör × dashboard endpoint geçer
- [ ] i18n leak guard CI'da temiz (0 hardcoded literal, 0 maritime-coupled key)
- [ ] Manual E2E 13 adım, 11 sektör hepsi PASS
- [ ] Production smoke 200/200, log'da error yok
- [ ] Lighthouse Dashboard Performance ≥ 80
- [ ] Rollback prosedürü yazılı + bir kez denenmiş
- [ ] CHANGELOG.md güncellendi
- [ ] User Kaan tarafından "Tüm sektörlerde temizim" onayı

---

## 9. Test Çalıştırma Komutları

```bash
# Backend
cd backend
npx tsc --noEmit                                         # type check
npx vitest run                                           # tüm testler
npx vitest run dashboard-sector                          # sadece dashboard

# Frontend
cd frontend
npx tsc --noEmit
npx vitest run useTerminology
npx vitest run sector-snapshot
npm run i18n:leak                                        # script
npm run build                                            # production bundle

# Full
npm run build && npm run check:sector                    # entry point
```
