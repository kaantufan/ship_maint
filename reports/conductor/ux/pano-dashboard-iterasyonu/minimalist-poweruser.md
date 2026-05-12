# MINIMALIST + POWER USER Perspektif Raporu — Pano İterasyonu

> **Track**: UX Council
> **Topic**: pano-dashboard-iterasyonu
> **Mevcut dosyalar**: `frontend/src/pages/Dashboard.tsx`, `frontend/src/components/dashboard/widgets/*.tsx` (14 widget), `frontend/src/components/CommandPalette.tsx`, `QuickActionsBar`, `SetupChecklist`, `PersonalAssistant`, `MaintenanceCalendar`, `LastActions`.
> **Kısıt**: token-first custom CSS (default Tailwind utility yasak), cyan brand, glass/blur özelleşmiş, AI-slope reddedilir.

---

## MINIMALIST

> *Steve Krug — Don't Make Me Think. Az tıklama. Açık hiyerarşi. Gürültüsüzlük. Sahada eldivenli teknisyenin 1.5 saniye içinde ne yapacağına karar verebilmesi.*

### TL;DR
17 widget'ın aynı anda görünmesi *bilgi yoğunluğu* değil, *karar erteleme*. Saha teknisyenin (%60 kullanıcı tabanı) eldivenli parmağıyla ilk gördüğü 3 satır onun bugün ne yapacağını söylemeli — gerisi "Detay" linkinin arkasına itilmeli. Mevcut Pano "her şey eşit önemli" diyor, hiçbir şey önemli değil sonucuna varıyor. 5 ana öneri: rol-bazlı tek-ekran (above-the-fold ne göründüğünü senin rolün belirler), sektörel widget zorunluluğunun kaldırılması (varsayılan minimal), KPI sayısını 4'e sınırlamak, widget gruplama-katlama (accordion), boş durumların eğitici hale getirilmesi.

---

### Öneri 1: Rol-bazlı "Bugün" odaklı tek-ekran above-the-fold

**Before** (şu anki hal):
```
┌─────────────────────────────────────────────────────────────┐
│ [Hoş geldin, Semih]                              [Kullanıcı]│
│ ┌──────┬──────┬──────┬──────┬──────┬──────┐                │
│ │ KPI1 │ KPI2 │ KPI3 │ KPI4 │ KPI5 │ KPI6 │  ← 6 KPI       │
│ └──────┴──────┴──────┴──────┴──────┴──────┘                │
│ ┌─────────────────────┬────────────────────┐                │
│ │ SetupChecklist      │ QuickActionsBar    │                │
│ │ (kurulum %60)       │ (8 buton)          │                │
│ ├─────────────────────┼────────────────────┤                │
│ │ FleetHealthMap      │ MaintenanceCalendar│                │
│ ├─────────────────────┼────────────────────┤                │
│ │ DailyTasksList      │ LastActions        │                │
│ ├─────────────────────┴────────────────────┤                │
│ │ Sektörel widget #1  Sektörel widget #2   │                │
│ │ Sektörel widget #3  Sektörel widget #4   │                │
│ └────────────────────────────────────────────┘              │
│ ... fold'un altında 8+ widget daha                          │
└─────────────────────────────────────────────────────────────┘
```
Teknisyen telefon ekranında ilk 600px'de "Bugün ne yapmam lazım?" cevabını bulamıyor — scroll etmek zorunda.

**After**:
```
┌─────────────────────────────────────────────────────────────┐
│ Günaydın Semih  ·  Kuru Yük Tankerleri / NER-001            │
│                                                              │
│  Bugün senden bekleniyor                                    │
│ ┌────────────────────────────────────────────────────────┐  │
│ │ 3 iş emri  ·  1'i gecikmiş  ·  Tahmini 4s 20dk         │  │
│ │ ▸ NER-WO-0418  Yağ filtresi değişimi    14:00          │  │
│ │ ▸ NER-WO-0421  Pompa basınç kontrolü    15:30          │  │
│ │ ▸ NER-WO-0419  ⚠ Gecikmiş  Jeneratör revizyonu         │  │
│ │                                          [Tümünü Aç ›] │  │
│ └────────────────────────────────────────────────────────┘  │
│                                                              │
│  Dikkat                                                      │
│ ┌────────────────────────────────────────────────────────┐  │
│ │ 2 sertifika 30 gün içinde sona eriyor      [Görüntüle]│  │
│ │ 1 kritik stok eşik altında: Yağ filtresi   [Sipariş]  │  │
│ └────────────────────────────────────────────────────────┘  │
│                                                              │
│  ─────  Daha fazlasını gör  ▼  (collapsed by default)       │
│         KPI'lar · Filo haritası · Takvim · Sektörel        │
└─────────────────────────────────────────────────────────────┘
```

**Neden**: Krug'un birinci kuralı — sayfa sahibi "ne yapmalıyım?" sorusunu sorduğunda cevabı *taramadan* görmeli. Linear ve Superhuman'in 2026 patern'i: "today" / "now" odak, geri kalanı progressive disclosure. Teknisyen rolü için 6 KPI'nın 5'i alakasız (cost-trend bir TECHNICIAN için RBAC matrisinde okumalık bile değil — REQUESTER cost göremiyor demiştik; aynı mantık TECHNICIAN için "bugün ne yapmalıyım" alanında geçerli). KPI'ları ADMIN/MANAGER rolüne öteleyelim, TECHNICIAN için yerine "atanmış iş listesi + uyarı bandı" koyalım.

---

### Öneri 2: Sektörel widget *zorunluluğunu* kaldır, "öner ama gizle" yap

**Before**:
```
// Dashboard.tsx pseudo-code
const widgets = getWidgetsForSector(facility.sector);
// MARITIME → FleetHealthMap, CertificatesExpiring, SensorLiveChart
// MANUFACTURING → OEEDashboard, ProductionLine, ...
// hepsi her zaman görünür, kapatılamaz
```

Sektör seçildi diye OEEDashboard bütün ekranı kaplıyor — kullanıcı bunu hiç açmamış olabilir, bakım koordinatörü için "kurulu" yer kaplıyor.

**After**:
```
┌──────────────────────────────────────────────────────────┐
│ Senin için öneriler  (sektör: Üretim)         [Gizle ✕] │
│ ┌──────────────────────┬──────────────────────────────┐ │
│ │ + OEE Panosu         │ + Üretim Hattı Durumu        │ │
│ │   Üretim verimi      │   Hat-bazlı duruş            │ │
│ │   [Panoya Ekle]      │   [Panoya Ekle]              │ │
│ └──────────────────────┴──────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘

Kullanıcı "Panoya Ekle" dedikten sonra widget yerleşir.
Eklenmemiş widget'lar Pano'da yer kaplamaz.
Settings → Pano widget'ları'nda her zaman geri eklenebilir.
```

**Neden**: Sektör-zorunluluğu V6 mimari kararı — *erişim için doğru*, ama *gösterim için yanlış*. Kullanıcı belki o sektörde çalışıyor ama o widget'a hiç bakmıyor olabilir (örneğin bir gemide elektrik teknisyeni FleetHealthMap'i hiç açmaz, kendi gemisindeki sorunlara bakar). Krug: "kullanıcı kendi içini bilir, sen bilemezsin." Mevcut "sector ⇒ widget grid" haritalama bir varsayım. Onay-tabanlı eklemeye geçince Pano kişisel hale gelir, çöp temizlenir.

---

### Öneri 3: KPI 6 → 4 ve "okunabilir cümle" şeklinde sun

**Before**:
```
┌──────┬──────┬──────┬──────┬──────┬──────┐
│ 24   │ 87%  │ 3    │ 92%  │ 12   │ ₺48K │
│ Açık │ SLA  │ Geç  │ Sağ  │ Önle │ Aylık│
│ İş E │      │ İş   │      │      │ Mali │
└──────┴──────┴──────┴──────┴──────┴──────┘
```
6 sayı, 6 kısaltılmış başlık. "92% Sağ" → "sağlık skoru" mu, "sağlam" mı, "sağcı" mı? Sahada anlaşılmıyor.

**After**:
```
┌─────────────────────────────────────────────────────────┐
│  Bu hafta                                                │
│  24 açık iş emri, 3'ü gecikmiş.                          │
│  SLA başarısı %87 (geçen hafta %91 ↓ 4 puan).            │
│  Filo sağlık skoru %92.                                  │
│  Aylık bakım maliyeti ₺48,200 (bütçenin %78'i).         │
└─────────────────────────────────────────────────────────┘
```
4 satır, her satır tam cümle, her sayının yanında *bağlam* (önceki hafta, bütçe payı). Sayılar büyük font yerine cümleye gömülü.

**Neden**: Linear 2026 dashboard'ları "metric cards" yerine "narrative summary" patern'ine geçti — sayının değeri değişimle anlamlı. "%87 SLA" tek başına bir şey demiyor; "%87, geçen hafta %91, düşüş" derdi anlatıyor. KPI grid teknisyenler için *çok fazla yorumlama yükü*. Cost (₺48,200) zaten sadece MANAGER+ rolüne görünür — RBAC ile bu satır gizlenir, kalanları okunur kalır.

---

### Öneri 4: Widget gruplama — accordion ile "katla, açtırma"

**Before**: 14 widget Pano'da düz grid olarak listelenir. Hepsi expanded.

**After**:
```
┌─────────────────────────────────────────────────────────┐
│  Bugün                                            [▾]   │
│  • Atanan iş emirleri (3)                               │
│  • Bekleyen onaylar (1)                                 │
├─────────────────────────────────────────────────────────┤
│  Sağlık ve Uyarılar                              [▸]   │
│  6 uyarı  ·  filo %92                                   │
├─────────────────────────────────────────────────────────┤
│  Bakım Planı                                      [▸]   │
│  Bu hafta 12 PM, gelecek hafta 8                        │
├─────────────────────────────────────────────────────────┤
│  Stok ve Tedarik                                  [▸]   │
│  2 alarm, 1 sipariş yolda                               │
├─────────────────────────────────────────────────────────┤
│  Sektörel Görünümler                              [▸]   │
│  Filo Haritası · Sertifikalar · Sensör                  │
└─────────────────────────────────────────────────────────┘
```

5 grup, sadece "Bugün" varsayılan açık. Kullanıcı tıklayarak diğerlerini açar — açma durumu localStorage'da saklanır.

**Neden**: Mevcut Pano "feature gallery" — biz neler yapıyoruz vitrini. Kullanıcının iş akışı değil. Gruplandırma + accordion = *progressive disclosure* (Nielsen Norman 2025 sahiplenilen patern). Sahnede sadece bir oyun var (Bugün); kulis (diğer gruplar) bir tık uzakta. Mobil ekranda bu özellikle kritik — 14 widget × 200px = 2800px scroll, ölü. 5 grup × 80px başlık = 400px, başlıklar görünür.

---

### Öneri 5: Boş durumları *eğitim* yap, *uyarı* değil

**Before**: SetupChecklist %0 ise:
```
┌──────────────────────────────┐
│ Kurulum %0                   │
│ ☐ İlk tesisi ekle            │
│ ☐ İlk personeli ekle         │
│ ☐ İlk iş emri              │
│ ☐ İlk envanter kalemi        │
└──────────────────────────────┘
```
Kart sürekli görünür, %100 olunca kaybolur. Arada "%60" gibi orta düzeyde takılır ve gürültü yapar.

**After**:
- %0 → Pano'da TEK BİR şey görünür: dev "Hoş geldin" karşılama + ilk adım. Hiçbir başka widget yok.
- %1-%99 → SetupChecklist sağ üstte daraltılmış pill: `Kurulum %60 ▸`. Tıklanınca açılır.
- %100 → Pill kaybolur, Pano normal moda geçer.

```
%0 ekran:
┌─────────────────────────────────────────────────────────┐
│                                                         │
│      Hoş geldin Semih                                   │
│      Önce ilk tesisini ekleyelim.                       │
│                                                         │
│      Tesis = bakım yaptığın bir gemi, fabrika, saha.   │
│      Tek bir tesisle başlayabilirsin.                  │
│                                                         │
│      [+ İlk tesisi ekle]    [Bir örnekle başla]        │
│                                                         │
└─────────────────────────────────────────────────────────┘

%60 ekran:                                  Pill (sağ üst):
[Normal Pano içeriği]                        [Kurulum %60 ▸]
```

**Neden**: Krug'un "first 5 seconds" testi — yeni kullanıcı landed olduğu Pano'da %0 SetupChecklist'i normal widget'larla yan yana görüyor, "neye bakmalıyım?" sorusu doğuyor. Boş Pano'da widget'lar gri-mock data ile durur (kötü) ya da "veri yok" yazar (kötü). Çözüm: kurulum tamamlanmadıkça Pano'yu hiç gösterme; tek bir guided eylem koy. Onboarding ve dashboard arasındaki sahte ayrımı kaldır.

---

### Sevdiklerim
- `SetupChecklist` mevcut — temel doğru, sadece sergileme yanlış. Pill'e indirme küçük dokunuş.
- `PersonalAssistant` sağ-altta sabit, AI-slope değil — *ima eden* bir varlık, *bağıran* değil. Bırakalım.
- `QuickActionsBar` bileşeni kullanılıyor — bu zaten "az tıklama" felsefesinin somut göstergesi.
- Token-first custom CSS politikası ekibin gözettiği şey — bu önerilerin uygulanması default Tailwind utility'e düşmeden mümkün, mevcut design token sözlüğü yeter.
- `useTerminology()` hook sektörel kelime çevirisi yapıyor (gemi/fabrika/saha) — minimalist narrative'leri burada toplayabiliriz.

### Dert ettiklerim
- 14 widget dosyası `frontend/src/components/dashboard/widgets/*` — kod-temizliği açısından silinmemeli (sektörel kullanıcı isteyebilir), ama *registry*'den kaldırılmalı: "user-add" akışıyla geri gelirler. Bu küçük bir refactor — `dashboardWidgetRegistry.ts` zaten var, "varsayılan-açık" yerine "öneri" alanına itilirler.
- `MaintenanceCalendar` bir tam widget — gerçek değeri var ama Pano'da görünmesi şart değil. /maintenance sayfasında daha geniş haliyle yaşıyor. Pano'dan kaldırıp accordion içine "Bu hafta: 12 PM" özetine indirelim.
- `LastActions` — bir activity feed. Faydalı ama Pano'nun değerli üst-yarısını hak etmiyor. Accordion altında bir gruba ait olabilir, ya da sağ-altta `PersonalAssistant` ile birleşebilir ("son senin ne yaptığını + size yardım" tek panel).
- Çoğu widget mock/loading state'e düştüğünde *gri kart* gösteriyor — bu boş state estetik açıdan kötü. Skeleton + "veri yok, çünkü..." cümlesine çevrilmeli.
- 6 KPI'dan biri "expiringCerts" — maritime için kritik, manufacturing için anlamsız. KPI seçimi sektör-koşullu yapılıyor (`getCriticalKpi()` fonksiyonu var) ama *sayı* 6 sabit; minimalist için bu 3-4'e inmeli ve rol kontrolü eklenmeli (TECHNICIAN cost görmez vs.).

### Kararsız nokta (Moderatöre)
**MaintenanceCalendar'ı Pano'dan tamamen çıkarmak mı yoksa "Bu hafta" mini-takvim haline indirgemek mi?** Tam takvim çoğu kullanıcının her açılışta lazım olduğu şey değil — bakım planlayıcısı için günlük araç, teknisyen için haftalık özet yeter. Ama bazı müşterilerin "ana sayfada takvim olsun" istediği görüşü olabilir. Önerim: A/B test edilebilir bir karar — Moderatör mevcut kullanıcı verisinde takvim widget'ına tıklama oranını çekersek karar netleşir.

---

## POWER USER

> *Linear · Raycast · Superhuman 2026 patern'leri — keyboard-first, command palette her şeyi yapar, latency hissedilmez, density yüksek, mouse opsiyonel. Yöneticiler ve günde 4+ saat sistemde olan koordinatörler.*

### TL;DR
Mevcut `CommandPalette.tsx` *navigation-only* — yani G D ile dashboard'a git, G W ile work orders'a git. Bu Ctrl+K'nın *temeli* ama Linear/Raycast 2026 standardı bunun *çok ötesinde*: command palette bir *eylem motorudur*. "İş emri oluştur — NER-001 gemisi — yağ değişimi — Ali'ye ata — yarın 14:00" tek komutla, Pano'yu hiç ayrılmadan. 5 öneri: (1) palette'i action-executor'e yükselt, (2) Pano'ya keyboard navigasyon ve focus ring eklensin, (3) inline editing — Pano kartından doğrudan WO status değiştir, (4) density mode toggle (Cmd+Shift+D), (5) recent + frequent listesi palette'in en üstüne.

---

### Öneri 1: Command Palette'i *action-executor*'e yükselt

**Before** (mevcut `CommandPalette.tsx`):
```
Ctrl+K  →
┌──────────────────────────────────────┐
│  🔍 Ara...                            │
├──────────────────────────────────────┤
│  GEZINTI                             │
│  🏠 Pano                  G D        │
│  📋 İş Emirleri           G W        │
│  📦 Envanter              G I        │
│  👥 Personel              G P        │
│  ...                                 │
│                                      │
│  HIZLI EYLEMLER                      │
│  ➕ Yeni İş Emri          C W        │
│  ➕ Yeni Tesis            C F        │
└──────────────────────────────────────┘
```

Sadece navigation. "Yeni İş Emri" tıklayınca yeni sayfaya açıyor ve **orada formu doldurmak gerekiyor**.

**After**:
```
Ctrl+K  →
┌────────────────────────────────────────────────────────────┐
│  > yeni iş emri NER-001 yağ değişimi ali yarın 14:00       │
├────────────────────────────────────────────────────────────┤
│  ✨ YORUMLANDI                                              │
│  Tip      :  İş Emri                                       │
│  Tesis    :  NER-001 (Maritime)                             │
│  Başlık   :  Yağ değişimi                                   │
│  Atanan   :  Ali Yılmaz                                     │
│  Vade     :  Yarın 14:00 (13 Mayıs 2026, 14:00)            │
│  Öncelik  :  ━ (default: Orta)                              │
│                                                             │
│  [Enter] Oluştur    [Tab] Düzenle    [Esc] İptal           │
├────────────────────────────────────────────────────────────┤
│  AYARLAR — Bir alanı değiştir:                              │
│  /öncelik yüksek      /durum açık       /tip arıza         │
└────────────────────────────────────────────────────────────┘

Enter →  Oluşturuldu — NER-WO-0422       [3 ms]
         Pano üst banner: ✓ NER-WO-0422 oluşturuldu  [Aç ›]
```

Komut bütün form'u tek satırda alır. Slash-command'lar ile alan düzenleme. Backend `POST /api/work-orders` zaten var — palette parser'ı doğal-dil → form mapping yapar. Belirsiz alanlar palette'in ikinci yarısında soru sorar:

```
> yeni iş emri yağ değişimi
┌────────────────────────────────────────────────────────────┐
│  Eksik: tesis                                               │
│  ↑↓ Seç:                                                    │
│   ▸ NER-001  Kuru Yük Tankerleri                            │
│     NER-002  Petrol Tankerleri                              │
│     NER-003  Manisa Üretim Hattı                            │
└────────────────────────────────────────────────────────────┘
```

**Neden**: Linear'ın 2026 palette'i `Cmd+K` ile *tüm CRUD'u* halleder — issue oluştur, assignee değiştir, status değiştir, label ekle — sayfa değişmez. Raycast standardı: "the keyboard is the interface, the UI is the visualization." Power user için tıklama saniye, yazma milisaniye. Mevcut palette navigation-only kalırsa power user gene mouse-mode'a düşer. Backend zaten REST API'ye sahip — palette ile UI arasındaki bağlantı tek bir `executeCommand(parsed)` orchestrator. Doğal-dil parser ya regex-tabanlı (basit slot-filling) ya AI-asistanlı (gpt-4o-mini zaten kullanılıyor, memory: `ai_provider_o4mini`). Önerim *kademeli*: önce slash-command DSL (`/wo "yağ değişimi" facility:NER-001 assignee:ali due:tomorrow-14:00`), sonra doğal dil katmanı ekle.

---

### Öneri 2: Pano'ya tam keyboard navigation + focus ring

**Before**: Pano widget'ları arasında Tab ile dolaşılamıyor (çoğu div, button değil). Klavye-only kullanım imkânsız.

**After**:
```
Pano hotkey haritası:
─────────────────────────────────────
j / ↓        Bir sonraki widget'a in
k / ↑        Bir öncekine
h / ←        Widget içinde sol
l / →        Sağ
Enter        Seçili widget'ı genişlet / öğeyi aç
.            Seçili öğenin bağlam menüsünü aç
e            "Edit" — seçili WO/parça için inline edit
x            Seçili öğeyi işaretle (multi-select)
?            Hotkey help (overlay)
gd / gw / gi / gp / gs   ... (navigation, mevcut)
```

Focus ring (token-first, mor değil):
```css
.is-focused {
    box-shadow: 0 0 0 2px var(--neryth-cyan-400),
                0 0 0 4px color-mix(in srgb, var(--neryth-cyan-400) 25%, transparent);
    outline: none;
}
```

Görsel olarak Pano'da seçim:
```
┌────────────────────────────────────┐
│  Bugün senden bekleniyor           │
│  ┌──────────────────────────────┐  │
│  │ NER-WO-0418  Yağ filtresi    │  │  ← j ile geldim, focus halka
│  │ 14:00 · Ali Yılmaz           │  │
│  │ [.] Menü   [e] Edit   [Enter]│  │
│  └──────────────────────────────┘  │
│  ▸ NER-WO-0421  Pompa basınç ...   │
│  ▸ NER-WO-0419  Jeneratör revizyon │
└────────────────────────────────────┘
```

**Neden**: Linear, Superhuman, Vim, GitHub — hepsi j/k navigation kullanıyor. Power user'ın kası bu. Tab+arrow standardı işe yarar ama power user'lar j/k bekler. `?` ile keyboard cheat-sheet açılması Raycast/Linear'da zorunlu. Mevcut `CommandPalette.tsx`'te `useEffect` ile global keyboard listener var — aynı handler genişletilir, durum (focused widget index) Zustand store'una yazılır. Frontend mimari değişikliği minimal: `useDashboardKeyboard()` hook + her widget kart için `data-dashboard-item` attribute. A11y açısından da büyük artı — screen reader'lar focus ring'i takip eder.

---

### Öneri 3: Inline edit — Pano kartından çıkmadan WO status değiştir

**Before**: Pano'daki DailyTasksList'te bir iş emrine tıklayınca /work-orders/:id sayfasına gidiliyor. Status değiştirmek için 3 tıklama + sayfa değişimi.

**After**:
```
[.] Bağlam menüsü açıldığında (mevcut kart üzerinde popover):

┌────────────────────────────────────┐
│  NER-WO-0418  Yağ filtresi         │
├────────────────────────────────────┤
│  Durum →   ● Açık                   │
│            ○ Devam ediyor    [s i]  │
│            ○ Tamamlandı      [s c]  │
│            ○ Beklemede       [s h]  │
│  Atanan →  Ali Yılmaz       [a]    │
│  Öncelik → Orta             [p]    │
│  Vade →    Yarın 14:00      [d]    │
│  ────────                          │
│  Aç              [Enter]            │
│  Sil             [⌫]                │
└────────────────────────────────────┘

s c → Tamamlandı işaretlendi → kart yeşil tik → akış güncellenir
```

Mutation `PATCH /api/work-orders/:id` zaten var — palette ya da inline menü aynı endpoint'i çağırır. Optimistic update + TanStack Query invalidation.

**Neden**: Power user yöneticisi sabah Pano'ya bakıp "şu üç işi gözden geçireyim" senaryosunda her item için sayfa açıp kapatmak işkence. Linear'da issue list'ten Cmd+J ile status, Cmd+Shift+A ile assignee değişir — Pano'da aynı mantık. Mevcut `WorkOrderStatusPie` widget'ı zaten status verisini gösteriyor; o görselin altına status değiştirme imkânı eklemek hibrit görüntü+aksiyon yaratır. Multi-select desteği (`x` ile mark, `s c` ile toplu Tamamlandı) sahada günde 20+ iş kapatan koordinatör için 10 dakika kazanır.

---

### Öneri 4: Density Mode toggle (Cmd+Shift+D)

**Before**: Sabit yoğunluk. Her satır ~64px yüksek. 14 widget × ortalama 200px = 2800px scroll.

**After**: Üç mod:
```
Cmd+Shift+D döngüsü:

[Comfortable]  varsayılan — satır 64px, padding bol
   ┌──────────────────────────────────────────┐
   │  NER-WO-0418                              │
   │  Yağ filtresi değişimi                    │
   │  14:00 · Ali · Maritime                   │
   └──────────────────────────────────────────┘

[Compact]      satır 40px, ikon+başlık+meta tek satır
   ┌──────────────────────────────────────────┐
   │ 📋 NER-WO-0418  Yağ filtresi  14:00  Ali │
   └──────────────────────────────────────────┘

[Dense]        satır 28px, tablo-stili monospace meta
   ┌──────────────────────────────────────────┐
   │ NER-WO-0418  Yağ filtresi  14:00 Ali #M  │
   │ NER-WO-0421  Pompa basınç  15:30 Veli #M │
   │ NER-WO-0419  Jeneratör     ⚠GEC  Ali #M  │
   └──────────────────────────────────────────┘
```

Tercih localStorage'a yazılır, Settings'te de görünür.

**Neden**: Linear'da Cmd+Shift+D üç density modu arasında geçiş yapar — kullanıcının ekranı, gözü, görev sayısı değişken. Power user 30 iş emrinin başlıklarını compact görmek ister, sahada teknisyen comfortable ile rahat eder. Token'lar zaten çoklu `--spacing-*` katmanlı (memory: design tokens cyan-tinted) — bir `[data-density="dense"]` selector ile padding/font-size override edilir, hiç default Tailwind utility'ye düşmeden. Çok ucuz kazanım, çok değerli.

---

### Öneri 5: Palette'in en üstünde "Sık kullanılan" + "Son"

**Before**: Ctrl+K açılınca sabit navigation listesi görünür. Aynı sıra, her gün.

**After**:
```
Ctrl+K →
┌────────────────────────────────────────────────────────────┐
│  🔍 ...                                                     │
├────────────────────────────────────────────────────────────┤
│  YAKIN ZAMAN                                                │
│  ▸ NER-WO-0418  Yağ filtresi değişimi      2dk önce        │
│  ▸ NER-001 / Ali Yılmaz                    8dk önce        │
│  ▸ /work-orders                            12dk önce       │
├────────────────────────────────────────────────────────────┤
│  SIK KULLANILAN                                             │
│  ▸ Yeni İş Emri                            C W             │
│  ▸ Pano                                    G D             │
│  ▸ Bakım Takvimi                           G M             │
├────────────────────────────────────────────────────────────┤
│  TÜM KOMUTLAR                                               │
│  (mevcut liste)                                             │
└────────────────────────────────────────────────────────────┘
```

`recent` listesi son 10 navigation/action'ı `localStorage` ya da `sessionStorage`'da tutar — entity-level (WO, facility, user). `frequent` ise `count` × `recency` skoruyla sıralanır (basit decay formülü).

**Neden**: Raycast ve Superhuman'ın "muscle memory" felsefesi — kullanıcı palette açtığında *en olası ihtiyaç* hemen üstte. Power user günde 50+ kez palette açıyor — sıralama doğru olursa her seferinde 2 tuş tasarrufu, çarp 50 = 100 tuş/gün. Mevcut palette implementation'a 30-40 satır kod ekleme. State frontend-only — backend dokunulmaz. Privacy: storage tenant-bazlı (multi-tenant izolasyonu zaten facility-level çalışıyor, bu sadece UI tercihi olduğu için tehlike yok ama yine de localStorage key'ine companyId prefix konmalı).

---

### Sevdiklerim
- `CommandPalette.tsx` mevcut, terminology hook ile sektörel terimleri çekiyor — temel doğru, sadece *action layer* eksik.
- `QuickActionsBar` zaten "az tıklama" eğilimini gösteriyor — power user için bunu Ctrl+K'ya migrate edebiliriz, mouse tarafında da kalabilir.
- TanStack Query kullanılıyor — optimistic update'ler power user inline-edit önerisi için doğrudan hazır.
- Token-first CSS rejimi power user density mode'una direkt elveriyor — `[data-density="dense"]` selector zaten ekibin gözettiği pattern.
- `useTerminology()` sektörel kelimeleri çeviriyor — palette'in komut yorumlama katmanı bu hook'tan beslenirse "yeni iş emri" / "yeni filo görevi" / "yeni üretim emri" aynı endpoint'e gider.

### Dert ettiklerim
- Mevcut palette'in `keywords` array'i statik. Sektör değişince güncellenmiyor — *anahtar kelimeler de* terminology'ye bağlanmalı.
- Global keyboard listener `CommandPalette.tsx` içinde — eğer Pano keyboard navigation eklersek event delegation sırası dikkatle yönetilmeli (Modal açıkken Pano j/k dinlememeli). React context ile `KeyboardScope` provider önerilir.
- `PersonalAssistant` sağ-altta — power user için fazlasıyla "yumuşak". Power user AI'sını palette üstünden istiyor (`?yağ filtresi nereden alınır` tipinde palette query). Personal Assistant component yeniden konumlandırılmasa bile palette'in "ASK AI" satırı ile entry-point sunulmalı.
- Inline edit + multi-select için audit log entegrasyonu kritik — batch operasyonların hepsi audit log'a yazılmalı (mevcut middleware chain'de `auditLog` zaten var, ama batch endpoint'i yoksa palette tek tek N kez çağırır, audit kirlenir). `PATCH /api/work-orders/batch` endpoint'i önerilir.
- Density mode global state olduğu için Zustand store'a `uiPreferences` slice eklemek gerek — şu an localStorage doğrudan okunuyor olabilir, tutarsızlık riski var.

### Kararsız nokta (Moderatöre)
**Komut palette'inin doğal-dil parser'ı AI tabanlı mı, yoksa rule-based slash DSL mi olsun?** AI parser (gpt-4o-mini ile) güçlü ama latency 800ms-2s, ayrıca rate limit (5/dk burst, 100/gün) palette'i fazla kullanan power user'ı erkenden sınırlar. Rule-based slash command DSL (örnek: `/wo "Yağ" facility:NER-001 due:tomorrow-14:00`) anlık ama syntax öğrenme yükü var. Önerim: hibrit — slash DSL hızlı yol (default), kullanıcı tam cümle yazınca palette "Bunu AI ile yorumlayayım mı? [Enter]" sorar ve ancak onayla AI tetiklenir. Bu Moderatör'ün rate limit politikası + AI bütçe kararıyla doğrudan ilişkili.

---

## Karşılaştırma — İki Perspektif Çakışıyor mu?

Çakışmıyor — aynı problemi farklı kullanıcı segmenti için çözüyor:

| Boyut | Minimalist (TECHNICIAN, REQUESTER, VIEWER) | Power User (ADMIN, MANAGER) |
|-------|---------------------------------------------|------------------------------|
| Pano above-the-fold | "Bugün bekleniyor" + uyarı | KPI özet + tüm widget |
| Widget sayısı | 2-3 grup, accordion ile katlı | 14, density mode ile zaten okunur |
| Tıklama vs klavye | Tıklama, geniş hedef | Klavye-first, palette her şey |
| Density | Comfortable | Dense |
| AI yorumlama | Yok (gürültü) | Palette'te opsiyonel |

**Birleştirme önerisi**: Pano'ya bir "Mod" toggle — `Sade` / `Yoğun` — kullanıcı tercihi olarak (Settings'te de + Cmd+Shift+M ile). `Sade` = Minimalist önerilerini uygular, `Yoğun` = Power User önerilerini uygular. Yeni kullanıcılar varsayılan olarak `Sade`, Settings'te değiştirebilir; ADMIN+ rolleri ilk girişte "Yoğun moda geç" tooltipi görür.

Bu *tek bir kararı* Moderatör vermeli — yoksa Pano her zaman ortada kalır, ikisini de tatmin edemez.
