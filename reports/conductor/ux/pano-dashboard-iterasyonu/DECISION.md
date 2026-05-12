# Moderatör Kararı — Pano Dashboard İterasyonu

> **Track**: UX Council
> **Topic**: pano-dashboard-iterasyonu (Run #3)
> **Tarih**: 2026-05-13T02:30:00+03:00
> **Kaynaklar**:
> - `reports/conductor/ux/pano-dashboard-iterasyonu/minimalist-poweruser.md`
> - `reports/conductor/ux/pano-dashboard-iterasyonu/mobile-a11y.md`
> **Authority**: READ-ONLY (kod yazılmıyor, plan üretiliyor)

---

## Bağlam

Neryth'in Pano (Dashboard) sayfası şu an "tek layout, herkes için aynı" modelinde: 6 KPI + 17 widget + sektörel grid + Calendar + LastActions + QuickActionsBar + SetupChecklist + PersonalAssistant. Kullanıcı dağılımı: %60 saha teknisyeni (mobile-first), %40 yönetici (desktop). Mevcut Pano "her şey eşit önemli" diyor — sonuç olarak hiçbir şey önemli değil. Bilgi yoğunluğu yüksek ama önceliklendirme yok.

4 perspektif (Minimalist, Power User, Mobile First, A11y/WCAG 2.2 AA) ayrı raporlar ürettiler. Bu doküman 4 perspektifi karşılaştırır, çatışmaları çözer ve uygulama planı çıkarır.

---

## Çatışma Matrisi

| Boyut | MIN (Minimalist) | PWR (Power User) | MOB (Mobile First) | A11Y | Çatışma? |
|-------|------------------|------------------|--------------------|------|----------|
| **Bilgi yoğunluğu** | düşük (3-bölge, accordion) | yüksek (density toggle Cmd+Shift+D) | düşük (3-bölge zorunlu) | orta (1.5x line-height min) | EVET (MIN+MOB vs PWR) |
| **Rol bazlı split** | EVET (above-the-fold rol-bazlı) | yorum yok | EVET (route-level: /technician vs /manager) | EVET (rol bazlı bildirim) | HAYIR (uyumlu) |
| **KPI sayısı** | 6→4 (cümle ile) | 6 kalsın (filter+sort) | 0 (TECHNICIAN için) | erişilebilir okunabilir cümle | EVET (MIN/MOB vs PWR) |
| **Sektörel widget zorunluluğu** | öner ama gizle (opt-in) | shortcut ile aç-kapa | mobile'da kart-özet | aria-label gerekli | HAYIR (uyumlu — hepsi opt-in lehinde) |
| **Command palette** | gizli (Cmd+K hint) | core executor (j/k nav, inline edit) | mobile'da yok | keyboard-first | HAYIR (mobile'da yok, desktop'ta core) |
| **Offline-leaning** | yorum yok | yorum yok | EVET (cached son 5 WO) | yorum yok | HAYIR |
| **Reduced motion** | yorum yok | yorum yok | yorum yok | ZORUNLU (chart anim fallback) | HAYIR (sadece A11Y) |
| **Contrast 4.5:1** | yorum yok | yorum yok | yorum yok | ZORUNLU (status renkleri 3-sinyal) | HAYIR (sadece A11Y) |
| **Density toggle** | "Sade" default | "Yoğun" toggle | "Sade" zorunlu mobile | yorum yok | EVET (MOD görüş ayrılığı) |
| **PersonalAssistant** | FAB göster | core component | "yer kaplıyor" eleştirisi | aria-label sorunlu | HAYIR (uyumlu — yer küçültülmeli) |

---

## Verilen Karar

### Karar 1 — Rol-bazlı Pano split (route-level)

**KABUL EDİLDİ** (MOB önerdi, MIN ve A11Y desteklediler, PWR çatışmadı)

- `GET /dashboard` → middleware redirect:
  - TECHNICIAN, REQUESTER → `/dashboard/technician` (yeni `TechnicianDashboard.tsx`)
  - ADMIN, MANAGER, SUPER_ADMIN → `/dashboard/manager` (mevcut `Dashboard.tsx`, isim değişir)
  - VIEWER → `/dashboard/manager` (read-only)
- Bu V6 mimari kararıyla uyumlu (RBAC'in 6 roller × user-experience tasarımı).
- Mobile'da TECHNICIAN için: 3-bölgeli alt-yarı reach layout (Üst %25 vardiya kartı, Orta %45 öncelikli WO listesi, Alt %30 prime-thumb zone aksiyonlar).

### Karar 2 — KPI 6→4, ADMIN/MANAGER rolüne öteleme

**KABUL EDİLDİ** (MIN ve MOB önerdi, PWR çatışmadı çünkü Manager Pano'da KPI'lar zaten kalıyor)

- TECHNICIAN Pano'da KPI'lar **kaldırılır**. Yerine "Bugünkü vardiyam + Atanan WO sayım + Gecikme sayım" kartı (1 kart, 3 satır).
- MANAGER Pano'da KPI'lar 6→4 düşürülür. Kalan 4: Açık WO, SLA uyum %, Önleyici bakım tamamlanma %, Aylık maliyet (rol-bazlı; SUPER_ADMIN multi-tenant).
- KPI'lar "okunabilir cümle" formatında: `"Açık 24 iş emri (3 gecikmiş)"` — 6 ayrı kart yerine.

### Karar 3 — Sektörel widget zorunluluğu opt-in'e çevrilir

**KABUL EDİLDİ** (4 perspektif de uyumlu)

- `getWidgetsForSector(sector)` artık **default panel content** değil, **suggestion list** üretir.
- Pano'da "Senin için öneriler" alanı (collapsed by default, Settings → Pano widget'larında her zaman ulaşılabilir).
- Eklenmemiş widget'lar Pano'da yer kaplamaz.
- Veritabanı: `UserDashboardPreferences { userId, facilityId, enabledWidgets: String[], layout: JSON }` (yeni tablo).

### Karar 4 — Command Palette: Power User executor, ama mobile'da yok

**KABUL EDİLDİ** (PWR önerdi, MOB karşı değil — mobile'da Cmd+K mantıksız zaten)

- Desktop'ta CommandPalette.tsx executor'a yükseltilir: j/k navigation, inline edit, action runner. Sade Pano kuralını bozmaz çünkü palette **gizli** (Cmd+K hint sadece).
- Mobile'da yer almaz. Onun yerine BottomTabBar + prime-thumb FAB.
- Density toggle (Cmd+Shift+D) **sadece desktop**, mobile'da "Sade" zorunlu.

### Karar 5 — A11y zorunlu, blocker

**KABUL EDİLDİ** (A11Y'nin 5 önerisi hepsi blocker)

- Chart aria-label data summary (Recharts default zayıf) → `aria-describedby` ile sr-only summary
- LiveAnnouncer (aria-live="polite") → "Yeni WO atandı"
- Status renkleri 3-sinyal (renk + ikon + metin), 4.5:1 contrast
- Focus-visible restore (kullanıcı keyboard kullandığında belirgin)
- Reduced-motion → animasyonlu chart fallback (statik snapshot)
- Skip-link → "Ana içeriğe atla" linki

### Karar 6 — Offline-leaning IndexedDB cache

**KABUL EDİLDİ** (MOB önerdi, çatışan yok)

- Service Worker + IndexedDB ile son 5 atanmış WO cache.
- Bağlantı kesilse bile teknisyen ilk açılışta görüntüleyebilsin.
- Yeni veri yokken cache stale gösterilir + "Bağlantı yok, en son X dakika önce güncellendi" rozeti.

### Karar 7 — Density toggle çatışması

**Moderatör Kararı**: Default = **Sade**, Power-user toggle Cmd+Shift+D ile "Yoğun" moda geçer. Mobile'da **sade zorunlu** (toggle yok).

**Gerekçe**: %60 saha teknisyeni → sade default doğru. %40 yönetici power-user'lar için density toggle escape hatch sağlar. MIN ve MOB savaş kaybetmedi, PWR de body-of-work'ünü kaybetmedi.

---

## Hangi Perspektifin Hangi Önerisi Kabul Edildi

- **MIN (Minimalist)**: 5/5 kabul
  - ✅ Rol-bazlı tek-ekran above-the-fold
  - ✅ Sektörel widget zorunluluğunun kaldırılması
  - ✅ KPI 6→4 cümle formatı
  - ✅ Widget gruplama-katlama (accordion "Daha fazlasını gör")
  - ✅ Boş durumların guided onboarding'e çevrilmesi

- **PWR (Power User)**: 4/5 kabul, 1 nüans
  - ✅ Command Palette executor (j/k nav, inline edit)
  - ✅ Density toggle (Cmd+Shift+D) — sadece desktop
  - ✅ Recent + frequent palette listesi
  - ⚠️ "Yoğun" default önerisi → "Sade default" lehine değiştirildi (Mod çatışması Moderatör tarafından MIN+MOB lehine çözüldü)

- **MOB (Mobile First)**: 5/5 kabul
  - ✅ Route-level Manager/Technician split
  - ✅ 3-bölgeli alt-yarı reach layout
  - ✅ Offline cached son 5 WO
  - ✅ Sektörel widget mobile özet kart varyantı
  - ✅ PersonalAssistant + SetupChecklist yer-hakkı temizliği

- **A11Y**: 5/5 kabul (BLOCKER hepsi)
  - ✅ Chart sr-only summary + tablo fallback
  - ✅ aria-live LiveAnnouncer
  - ✅ Status renkleri 3-sinyal + 4.5:1 contrast
  - ✅ Focus-visible restore
  - ✅ Reduced-motion + locale format + skip-link

---

## Uygulama Planı (Adım Adım)

> Not: Bu plan Conductor tarafından üretildi — Kaan onayı sonrasında `neryth_ux` ve `neryth_fixer` agent'larına delege edilir.

### Faz 1 — Foundation (1-2 hafta, neryth_ux + neryth_fixer)
1. `UserDashboardPreferences` Prisma migration (yeni tablo).
2. `routes/dashboard.ts` middleware: rol-bazlı redirect.
3. `TechnicianDashboard.tsx` skeleton (3-bölgeli layout).
4. `Dashboard.tsx` rename → `ManagerDashboard.tsx`, KPI 6→4 + cümle formatı.
5. A11y baseline: skip-link, aria-live container, focus-visible CSS token, reduced-motion query.

### Faz 2 — Power User + Sectoral Opt-in (1-2 hafta)
6. CommandPalette executor: j/k nav, action runner, inline edit (3-5 action önce).
7. Density toggle (Cmd+Shift+D) — sadece desktop.
8. Sektörel widget "Senin için öneriler" panel — opt-in flow + Settings → Pano widget'ları.
9. Chart aria-label data summary (her widget chart için).

### Faz 3 — Mobile Offline + A11y Polish (1 hafta)
10. Service Worker + IndexedDB son 5 WO cache.
11. Bottom TabBar prime-thumb 4 aksiyon (Technician Pano altında).
12. Status renkleri 3-sinyal pass (badge + ikon + metin).
13. Locale-aware date/number formatting (i18n primary TR).

### Faz 4 — QA + Iterasyon (3-5 gün, fixer_control + neryth_tester)
14. A11y audit (axe-core, manual keyboard nav, screen reader test).
15. Mobile device test (iOS Safari, Android Chrome, gerçek el-eldivenli simulation).
16. Performance baseline (Lighthouse mobile, TTFT ölçümü).

**Toplam**: ~4-6 hafta tahmini (2 dev paralel).

---

## Risk

| Risk | Olasılık | Etki | Mitigation |
|------|----------|------|------------|
| Migration sırasında mevcut kullanıcıların dashboard preference'leri kaybolur | Düşük | Düşük | Migration script tüm kullanıcılara default preset atar |
| Route-level split sonrası MANAGER Pano'yu test eden TECHNICIAN'lar yetkisiz erişim hatası alır | Orta | Düşük | RBAC middleware Manager Pano'yu MANAGER+ rolüne kısıtlar (zaten var) |
| Service Worker cache stale data gösterir, kullanıcı yanlış WO'ya gider | Orta | Orta | Stale rozeti zorunlu + "Yenile" butonu açıkça görünür |
| Density toggle Cmd+Shift+D bazı browser/OS'da çakışır | Düşük | Düşük | Settings → Tercihler'de manuel toggle alternatifi |
| 4-6 haftalık iterasyon mevcut Sprint sırasıyla çakışır | Yüksek | Orta | Faz 1'i pilot olarak başlat, Faz 2-3 sonraki sprint'lere böl |

---

## Açık Karar (Kaan inputu lazım)

### Karar D-UX-01 — Implementation timing

**Soru**: Bu 4-6 haftalık iterasyonu **şimdi mi** başlatalım, **post-beta** mı?

**Bağlam**:
- Mevcut beta GO YEŞİL (memory'den). Pano şu an kullanılabilir, ama önceliklendirme zayıf.
- Saha teknisyeni feedback'i %60 kullanıcı tabanını oluşturuyor — TTFT iyileştirmesi onlar için kritik.
- Faz 1 (Foundation, route split + KPI revize) düşük riskli, 1-2 hafta.
- Faz 2-3 daha büyük (Command Palette executor, Service Worker offline).

**Seçenekler**:
1. **A. Şimdi Faz 1'i başlat** — neryth_ux + neryth_fixer'a delege, 1-2 hafta sonra QA gate. Faz 2-3 sonraki sprint.
2. **B. Post-beta'ya ertele** — Mevcut Pano'yu kullan, beta feedback'i topla, ondan sonra Faz 1-3'ü tam paket çalıştır.
3. **C. Sadece A11y minimum pass yap şimdi** — Skip-link, aria-live, contrast fix'leri 2-3 günde geçir. Geri kalan (route split, KPI, offline) post-beta.

**Conductor tavsiyesi**: **Seçenek C** — A11y minimum compliance gap'ini şimdi kapat (WCAG 2.2 AA olmamak yasal risk + beta feedback'i bozar). Route split + KPI revize + mobile flow post-beta'ya ertele (kullanıcı feedback'i ile birlikte iterasyon daha doğru).

**Kaan kararı**: bekliyor.

---

## Mockup Spec (Textual)

### TechnicianDashboard.tsx (mobile, 375x812 viewport)

```
┌─────────────────────────────────────────┐
│ ☰  Pano               👤 Semih · TR     │ ← header, 56pt
├─────────────────────────────────────────┤
│                                          │
│ Bugünkü Vardiyam                        │ ← üst %25 (~200pt)
│ ┌─────────────────────────────────────┐ │
│ │ ⏰ 08:00 - 16:00 · 4 sa 12 dk kaldı│ │
│ │ 📋 Sana atanmış 5 iş emri           │ │
│ │ ⚠️  2 gecikmiş                      │ │
│ │                       [Tümünü Aç ›] │ │
│ └─────────────────────────────────────┘ │
│                                          │
│ Öncelikli İş Emirleri                   │ ← orta %45 (~365pt)
│ ┌─────────────────────────────────────┐ │
│ │ 🔴 P1 · WO-0419                     │ │
│ │ Jeneratör revizyonu · Gecikmiş      │ │
│ │              [📷 Başla] [Detay]     │ │
│ ├─────────────────────────────────────┤ │
│ │ 🟡 P2 · WO-0418                     │ │
│ │ Yağ filtresi değişimi · 14:00       │ │
│ │              [📷 Başla] [Detay]     │ │
│ ├─────────────────────────────────────┤ │
│ │ 🟢 P3 · WO-0421                     │ │
│ │ Pompa basınç kontrolü · 15:30       │ │
│ │              [📷 Başla] [Detay]     │ │
│ └─────────────────────────────────────┘ │
│                                          │
├─────────────────────────────────────────┤ ← alt %30 prime-thumb (~245pt)
│ ┌──────────┬──────────┐                 │
│ │ 📷       │ 📝       │                 │
│ │ QR Tara  │ Hızlı    │                 │
│ │          │ Rapor    │                 │
│ ├──────────┼──────────┤                 │
│ │ 🔧       │ 📞       │                 │
│ │ Yedek    │ Acil     │                 │
│ │ Parça    │ Hat      │                 │
│ └──────────┴──────────┘                 │
└─────────────────────────────────────────┘
```

### ManagerDashboard.tsx (desktop, 1440px)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ☰  Yönetici Panosu             [🔍 Cmd+K]    🔔  👤 Semih (Manager) · TR   │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│ Bugün                                                                        │
│ ┌──────────────────────────────────────────────────────────────────────┐  │
│ │ Açık 24 iş emri (3 gecikmiş)  ·  SLA uyumu %87  ·  PM tamam %92      │  │
│ │ Aylık maliyet ₺48K  ·  Filo sağlığı: 11/12 OK, 1 dikkat (NER-007)   │  │
│ │                                              [Tüm KPI'ları gör ›]     │  │
│ └──────────────────────────────────────────────────────────────────────┘  │
│                                                                              │
│ ┌──────────────────────────────────┬───────────────────────────────────┐  │
│ │ İş Emirleri Akışı (Kanban)        │ Bakım Takvimi (haftalık)          │  │
│ │ [Yapılacak] [Devam] [Onay] [Bitti]│ Pzt Sal Çar Per Cum Cmt Paz        │  │
│ │  12 ay     6 dvm    3 ony    127  │ ▓▓▓ ▓▓▓ ▓░░ ▓▓░ ░░░ ░░░ ░░░     │  │
│ └──────────────────────────────────┴───────────────────────────────────┘  │
│                                                                              │
│ ─────  Senin için öneriler (Sektör: Denizcilik)  ▼ (collapsed)             │
│         + Filo Sağlık Haritası  + Sertifika Durumu  + Sensor Live          │
│                                                                              │
│ Son Aktiviteler                                                              │
│ ┌──────────────────────────────────────────────────────────────────────┐  │
│ │ 14:23 · Ahmet WO-0418'i kapattı                                       │  │
│ │ 13:45 · Sertifika YDB-201 yenilendi                                   │  │
│ │ ...                                                                    │  │
│ └──────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘

Density toggle "Yoğun" mode (Cmd+Shift+D):
- KPI cümlesi 2 satıra çıkar (12 KPI gösterir).
- Kanban kolonları daha dar, daha çok WO görünür.
- "Senin için öneriler" otomatik açık.
```

---

## Conductor Output

```json
{
  "report_path": "reports/conductor/ux/pano-dashboard-iterasyonu/DECISION.md",
  "delta_summary": "Pano için 4 perspektif analiz (Min+Pwr+Mob+A11y) — 19/20 öneri kabul (1 density default çatışması Moderatör tarafından sade lehine çözüldü). Karar: route-level Pano split (Technician vs Manager), KPI 6→4 cümle formatı, sektörel widget opt-in, CommandPalette executor (desktop), A11y WCAG 2.2 AA pass, offline-leaning IndexedDB cache. Implementation timing kararı (şimdi vs post-beta) Kaan'a ertelendi.",
  "decisions_added": [
    {
      "id": "ux-pano-implementation-timing",
      "track": "ux_council",
      "severity": "P2",
      "question": "Pano iterasyon planını (route split + KPI revize + A11y + mobile offline) şimdi mi başlatalım yoksa post-beta'ya mı erteleyelim?"
    }
  ],
  "topic_completed": "pano-dashboard-iterasyonu",
  "next_topic": "sidebar-information-architecture"
}
```
