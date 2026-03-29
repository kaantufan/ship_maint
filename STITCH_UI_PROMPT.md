# Neryth Maritime SaaS — Premium UI Redesign Prompt

> **Bu prompt, Stitch Den'e verilecek profesyonel UI tasarım direktifidir.**
> **Her sayfa için Dark ve Light mode ayrı ayrı tasarlanmalıdır.**

---

## 1. PROJE KİMLİĞİ

**Uygulama:** Neryth — Multi-tenant Maritime Maintenance SaaS
**Sektör:** Denizcilik / Gemi Bakım Yönetimi
**Hedef Kullanıcı:** Gemi operasyon müdürleri, bakım mühendisleri, filo yöneticileri
**Platform:** Web (Desktop-first, Mobile-responsive)
**Mevcut Stack:** React 18 + TypeScript + Tailwind CSS + Vite
**Referans Kalite Seviyesi:** Linear, Vercel Dashboard, Stripe Dashboard, Notion

---

## 2. TASARIM FELSEFESİ

### Temel İlkeler
- **"Calm Technology"** — Veri yoğun ama görsel olarak sakin. Kullanıcıyı bunaltmayan, bilgiyi katmanlı sunan tasarım.
- **"Data-First, Decoration-Second"** — Her piksel bir amaca hizmet eder. Dekoratif element yok, her görsel öğe bilgi taşır.
- **Progressive Disclosure** — İlk bakışta 5-7 kritik metrik, detaylar hover/click ile açılır.
- **F-Pattern Reading** — Sol üst köşeden başlayan, yatay tarayan göz hareketi akışına uygun layout.
- **60fps Smooth** — Tüm animasyonlar compositor-only properties (transform, opacity) kullanır. Jank yok.

### Marka Karakteri
Neryth bir "sessiz güç" temsil eder. Denizin derinliği ve sakinliği hissedilmeli. Abartılı efektler değil, ince detaylarla fark yaratan bir premium his. Bir otel lobisinin karanlık aydınlatması gibi — lüks ama rahat.

---

## 3. RENK SİSTEMİ

### Light Mode Paleti
```
Backgrounds:
  --n-bg-0:        #F1F4FA    (Ana zemin — hafif mavi-gri)
  --n-bg-1:        #E8ECF4    (İkincil zemin — sidebar hover, section bg)
  --n-panel:       #FFFFFF    (Kart/panel yüzeyi)
  --n-panel-alt:   #F7F8FC    (Input background, alternatif panel)

Accent (Purple-Violet):
  --n-accent:      #6651FF    (Primary CTA, aktif durumlar)
  --n-accent-light:#8371FF    (Hover states, secondary accent)
  --n-accent-muted:#6651FF14  (8% opacity — ikon container bg)
  --n-accent-glow: #6651FF28  (16% opacity — focus ring, glow)

Text:
  --n-text-0:      #192032    (Başlık, birincil metin — koyu lacivert)
  --n-text-1:      #39435C    (İkincil metin — açıklama, label)
  --n-muted:       #8892AB    (Placeholder, deaktif metin)

Semantic:
  --n-success:     #2A9470    (Yeşil — aktif, sağlıklı, tamamlandı)
  --n-warn:        #BF8435    (Amber — uyarı, dikkat)
  --n-crit:        #CD4F61    (Kırmızı — kritik, hata, acil)
  --n-info:        #3B82F6    (Mavi — bilgilendirme)

Borders & Strokes:
  --n-stroke:      #D1D8E8    (Standart border)
  --n-stroke-soft: #E2E8F4    (Subtle border — kart kenarları)
```

### Dark Mode Paleti
```
Backgrounds:
  --n-bg-0:        #0B0E18    (Ana zemin — derin grafit)
  --n-bg-1:        #101423    (İkincil zemin)
  --n-panel:       #121828    (Kart/panel — koyu lacivert)
  --n-panel-alt:   #1A2035    (Input background)

Accent (Purple-Violet — Daha Parlak):
  --n-accent:      #8875FF    (Dark modda biraz açık, okunaklı)
  --n-accent-light:#A594FF    (Hover)
  --n-accent-muted:#8875FF18  (9% opacity)
  --n-accent-glow: #8875FF30  (19% opacity)

Text:
  --n-text-0:      #ECF0FF    (Birincil — off-white)
  --n-text-1:      #B9C2DD    (İkincil)
  --n-muted:       #6B7A99    (Placeholder)

Semantic:
  --n-success:     #5ED1A6    (Parlak teal)
  --n-warn:        #E5A751    (Sıcak amber)
  --n-crit:        #F37085    (Parlak pembe-kırmızı)
  --n-info:        #60A5FA    (Açık mavi)

Borders:
  --n-stroke:      #495477    (Dark border)
  --n-stroke-soft: #2A3350    (Subtle dark border)
```

---

## 4. TİPOGRAFİ SİSTEMİ

### Font Ailesi
```
Primary:     "Inter", system-ui, -apple-system, sans-serif
Monospace:   "JetBrains Mono", "Fira Code", monospace  (kod, metrikler, ID'ler için)
```

### Tipografi Hiyerarşisi
```
Display (Hero/Dashboard Başlığı):
  Size: 32px / 2rem
  Weight: 700 (Bold)
  Letter-spacing: -0.025em (tracking-tight)
  Line-height: 1.2
  Color: --n-text-0

H1 (Sayfa Başlığı):
  Size: 24px / 1.5rem
  Weight: 600 (Semibold)
  Letter-spacing: -0.02em
  Line-height: 1.3

H2 (Section Başlığı):
  Size: 18px / 1.125rem
  Weight: 600
  Letter-spacing: -0.01em
  Line-height: 1.4

H3 (Kart Başlığı):
  Size: 16px / 1rem
  Weight: 600
  Line-height: 1.5

Body (Paragraf):
  Size: 14px / 0.875rem
  Weight: 400
  Line-height: 1.6
  Color: --n-text-1

Small (Label, Caption):
  Size: 12px / 0.75rem
  Weight: 500 (Medium)
  Letter-spacing: 0.02em (biraz açık)
  Text-transform: uppercase (labellar için)
  Color: --n-muted

Metric (Büyük Sayılar — KPI kartlarında):
  Size: 28px / 1.75rem
  Weight: 700
  Font-family: "Inter" (tabular-nums feature)
  font-variant-numeric: tabular-nums
  Letter-spacing: -0.02em
  Color: --n-text-0

Code/ID:
  Size: 13px / 0.8125rem
  Weight: 400
  Font-family: "JetBrains Mono"
  Color: --n-accent
```

---

## 5. SPACING & GRID SİSTEMİ

### 8px Base Grid (Linear Tarzı)
```
Tüm spacing'ler 8'in katları:
  4px  — icon-text gap, inline spacing
  8px  — compact element gap
  12px — form input padding (vertical)
  16px — kart iç padding, element arası gap
  20px — section padding-x
  24px — kart iç padding (büyük kartlar)
  32px — section gap
  48px — major section separator
  64px — page-level spacing
```

### Layout Grid
```
Sidebar:    256px expanded / 72px collapsed
Header:     56px height
Content:    max-width 1440px, padding 24px
Gap:        16px (grid gap)
Card Grid:  repeat(auto-fit, minmax(320px, 1fr))
```

---

## 6. BORDER RADIUS SİSTEMİ

```
XS:   4px   — badge, tag, inline element
SM:   6px   — input, small button
MD:   8px   — dropdown, tooltip
LG:   12px  — card, modal
XL:   16px  — large card, feature panel
2XL:  20px  — glass panel, dashboard widget
Full: 9999px — pill button, avatar, toggle
```

---

## 7. SHADOW & ELEVATION SİSTEMİ

```
Level 0 (Flat):
  none — düz yüzey, sadece border ile ayrım

Level 1 (Panel — Kartlar):
  Light: 0 1px 4px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)
  Dark:  0 1px 4px rgba(0,0,0,0.20), 0 1px 2px rgba(0,0,0,0.12)

Level 2 (Panel Hover — İnteraktif):
  Light: 0 8px 24px rgba(102,81,255,0.14), 0 2px 8px rgba(12,18,31,0.08)
  Dark:  0 8px 24px rgba(136,117,255,0.18), 0 2px 8px rgba(0,0,0,0.24)

Level 3 (Elevated — Modal, Dropdown):
  Light: 0 12px 40px -4px rgba(0,0,0,0.14), 0 0 0 1px rgba(0,0,0,0.04)
  Dark:  0 12px 40px -4px rgba(0,0,0,0.40), 0 0 0 1px rgba(255,255,255,0.06)

Accent Glow (Focus, Active State):
  Light: 0 0 0 3px rgba(102,81,255,0.18)
  Dark:  0 0 0 3px rgba(136,117,255,0.25)

Ambient Glow (Arka plan dekorasyon):
  Purple: 0 0 32px rgba(102,81,255,0.28)
  Teal:   0 0 24px rgba(47,125,109,0.25)
  Amber:  0 0 16px rgba(195,138,44,0.25)
```

---

## 8. GLASSMORPHISM SPESİFİKASYONU

### Glass Kart (Primary Surface)
```css
/* Light Mode */
background: rgba(255, 255, 255, 0.78);
backdrop-filter: blur(12px) saturate(1.4);
-webkit-backdrop-filter: blur(12px) saturate(1.4);
border: 1px solid rgba(209, 216, 232, 0.6);
border-radius: 20px;

/* Dark Mode */
background: rgba(18, 24, 40, 0.78);
backdrop-filter: blur(12px) saturate(1.3);
-webkit-backdrop-filter: blur(12px) saturate(1.3);
border: 1px solid rgba(73, 84, 119, 0.4);
border-radius: 20px;
```

### Glass Modal (Daha Opak)
```css
/* Light */
background: rgba(255, 255, 255, 0.96);
backdrop-filter: blur(20px) saturate(1.5);

/* Dark */
background: rgba(18, 24, 40, 0.96);
backdrop-filter: blur(20px) saturate(1.4);
```

### Glass Sidebar
```css
/* Dark Only (Sidebar always dark) */
background: rgba(11, 14, 24, 0.92);
backdrop-filter: blur(16px);
border-right: 1px solid rgba(73, 84, 119, 0.3);
```

### Kural: Blur Değerleri
- Standard card: `blur(12px)` — yeterli derinlik, performanslı
- Modal/Overlay: `blur(20px)` — daha güçlü ayrım
- Sidebar: `blur(16px)` — orta seviye
- **ASLA** `blur(40px+)` kullanma — performans maliyeti yüksek, görüntü bulanık

---

## 9. BUTON SİSTEMİ

### Primary Button
```css
/* Boyut: H 40px, Padding 16px 24px, Font 14px/600 */
background: var(--n-accent);
color: #FFFFFF;
border: none;
border-radius: 8px;
font-weight: 600;
transition: all 220ms cubic-bezier(0.4, 0, 0.2, 1);
cursor: pointer;

/* Hover */
background: var(--n-accent-light);
box-shadow: 0 8px 24px rgba(102,81,255,0.34);
transform: translateY(-1px);

/* Active/Pressed */
transform: translateY(0) scale(0.98);
box-shadow: 0 2px 8px rgba(102,81,255,0.20);

/* Focus */
outline: none;
box-shadow: 0 0 0 3px var(--n-accent-glow);

/* Disabled */
opacity: 0.45;
cursor: not-allowed;
transform: none;
box-shadow: none;
```

### Secondary Button (Ghost)
```css
background: transparent;
color: var(--n-text-1);
border: 1px solid var(--n-stroke);
border-radius: 8px;

/* Hover */
background: var(--n-panel-alt);
border-color: var(--n-accent-muted);
color: var(--n-text-0);

/* Active */
background: var(--n-accent-muted);
```

### Danger Button
```css
background: var(--n-crit);
color: #FAEAEA;

/* Hover — Dark glow */
box-shadow: 0 8px 24px rgba(205,79,97,0.30);
```

### Icon Button (Kare)
```css
width: 36px;
height: 36px;
border-radius: 8px;
display: flex;
align-items: center;
justify-content: center;
background: transparent;
color: var(--n-text-1);
border: 1px solid var(--n-stroke-soft);

/* Hover */
background: var(--n-panel-alt);
color: var(--n-accent);
border-color: var(--n-accent-muted);
```

### Button İkon Kullanımı
- **Lucide React** ikon seti kullan (tutarlılık için)
- İkon boyutu: 16px (small btn), 18px (default), 20px (large)
- İkon-text arası gap: 6px
- Sağ ok ikonu ile CTA butonları: `→` (ArrowRight)
- Loading state: Spinner (Loader2 ikonu, `animate-spin`)

---

## 10. FORM ELEMENTLERİ

### Text Input
```css
height: 40px;
padding: 8px 12px;
background: var(--n-panel-alt);
border: 1px solid var(--n-stroke-soft);
border-radius: 6px;
font-size: 14px;
color: var(--n-text-0);
transition: border-color 200ms, box-shadow 200ms;

/* Placeholder */
color: var(--n-muted);

/* Focus */
border-color: rgba(var(--n-accent-rgb), 0.5);
box-shadow: 0 0 0 3px rgba(var(--n-accent-rgb), 0.12);
outline: none;

/* Error */
border-color: var(--n-crit);
box-shadow: 0 0 0 3px rgba(var(--n-crit-rgb), 0.12);
```

### Label
```css
font-size: 12px;
font-weight: 500;
color: var(--n-text-1);
margin-bottom: 6px;
letter-spacing: 0.01em;
```

### Select / Dropdown
- Aynı input styling
- Custom chevron ikonu (ChevronDown — Lucide)
- Dropdown menu: Glass panel, Level 3 shadow, max-height 280px, scroll

### Toggle / Switch
```css
width: 44px;
height: 24px;
border-radius: 12px;
background: var(--n-stroke); /* Off state */
transition: background 200ms;

/* On state */
background: var(--n-accent);

/* Thumb */
width: 20px;
height: 20px;
border-radius: 10px;
background: #FFFFFF;
box-shadow: 0 1px 3px rgba(0,0,0,0.12);
transform: translateX(2px); /* Off */
transform: translateX(22px); /* On */
transition: transform 200ms cubic-bezier(0.4, 0, 0.2, 1);
```

---

## 11. KART & PANEL TASARIMI

### Standart Kart
```css
background: var(--n-panel);
border: 1px solid var(--n-stroke-soft);
border-radius: 16px;
padding: 20px;
box-shadow: var(--shadow-panel);
transition: box-shadow 220ms, transform 220ms;

/* Interactive Hover (opsiyonel) */
&:hover {
  box-shadow: var(--shadow-panel-hover);
  transform: translateY(-2px);
}
```

### Stat/KPI Kart
```
┌──────────────────────────┐
│  [🔵] ikon (32x32)       │  ← İkon renkli bg circle (accent-muted)
│                          │
│  TOTAL VESSELS           │  ← Label: 12px, uppercase, muted
│  47                      │  ← Metric: 28px, bold, text-0
│  ▲ 12% from last month  │  ← Trend: 12px, success/crit rengi + arrow
└──────────────────────────┘

İkon container:
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: rgba(var(--color-rgb), 0.10);
  display: flex;
  align-items: center;
  justify-content: center;

  İkon renk seçenekleri:
  - Blue:   #3B82F6 (info)
  - Green:  #2A9470 → dark: #5ED1A6
  - Amber:  #BF8435 → dark: #E5A751
  - Red:    #CD4F61 → dark: #F37085
  - Purple: #6651FF → dark: #8875FF
```

### Accent Bar Kartı (Sol Şerit)
```css
/* Sol kenarında 3px gradient çizgi */
&::before {
  content: '';
  position: absolute;
  left: 0;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 2px;
  background: linear-gradient(180deg, var(--n-accent-light), var(--n-accent));
}

/* Uyarı versiyonu */
&.warn::before {
  background: linear-gradient(180deg, var(--n-warn), rgba(var(--n-warn-rgb), 0.5));
  box-shadow: 0 0 8px rgba(var(--n-warn-rgb), 0.3);
}
```

---

## 12. TABLO TASARIMI

### Data Table
```
Header:
  background: var(--n-bg-1);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--n-muted);
  padding: 10px 16px;
  border-bottom: 1px solid var(--n-stroke-soft);

Row:
  padding: 12px 16px;
  font-size: 14px;
  color: var(--n-text-0);
  border-bottom: 1px solid var(--n-stroke-soft);
  transition: background 150ms;

Row Hover:
  background: var(--n-panel-alt);

Row Selected:
  background: rgba(var(--n-accent-rgb), 0.06);
  border-left: 2px solid var(--n-accent);

Pagination:
  Kompakt, sayfa numaraları pill şeklinde
  Aktif sayfa: accent bg, white text
  height: 32px butonlar
```

---

## 13. STATUS BADGE SİSTEMİ

```css
/* Base Badge */
display: inline-flex;
align-items: center;
gap: 6px;
padding: 4px 10px;
border-radius: 9999px; /* Pill */
font-size: 12px;
font-weight: 500;

/* Dot Indicator (Sol nokta) */
&::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

/* Varyantlar — Light Mode */
.success: bg #ECFDF5, color #059669, dot #10B981
.warning: bg #FFFBEB, color #B45309, dot #F59E0B
.danger:  bg #FEF2F2, color #DC2626, dot #EF4444
.info:    bg #EFF6FF, color #2563EB, dot #3B82F6
.neutral: bg #F3F4F6, color #6B7280, dot #9CA3AF

/* Varyantlar — Dark Mode */
.success: bg rgba(94,209,166,0.12), color #5ED1A6
.warning: bg rgba(229,167,81,0.12), color #E5A751
.danger:  bg rgba(243,112,133,0.12), color #F37085
.info:    bg rgba(96,165,250,0.12), color #60A5FA
.neutral: bg rgba(107,122,153,0.12), color #6B7A99
```

---

## 14. GRAFİK & VİZUALİZASYON

### Recharts Tema
```
Grid Lines:
  stroke: rgba(var(--n-stroke-rgb), 0.3)
  strokeDasharray: "3 3"

Axis Text:
  fill: var(--n-muted)
  fontSize: 11
  fontFamily: "Inter"

Tooltip:
  Glass panel background
  border: 1px solid var(--n-stroke-soft)
  border-radius: 8px
  padding: 12px 16px
  backdrop-filter: blur(8px)
  box-shadow: Level 3

Line/Area Chart Renkleri:
  Primary:   var(--n-accent)       #6651FF / #8875FF
  Secondary: var(--n-success)      #2A9470 / #5ED1A6
  Tertiary:  var(--n-warn)         #BF8435 / #E5A751
  Quaternary:var(--n-info)         #3B82F6 / #60A5FA

Area Fill:
  Gradient from top color 20% opacity → bottom transparent

Bar Chart:
  border-radius: 4px (top corners)
  bar gap: 4px

Donut/Pie:
  innerRadius: 60% of outerRadius
  Merkeze büyük metrik sayı
```

### Chart Container
```css
.chart-container {
  background: var(--n-panel);
  border: 1px solid var(--n-stroke-soft);
  border-radius: 16px;
  padding: 20px;
}

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.chart-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--n-text-0);
}

.chart-legend {
  display: flex;
  gap: 16px;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--n-text-1);
}

.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
```

---

## 15. ANİMASYON & GEÇİŞ SİSTEMİ

### Timing
```
Micro (instant feedback):   150ms
Default (hover, focus):     200ms
Standard (panel open):      220ms
Emphasis (page transition): 300ms
Dramatic (modal/drawer):    400ms

Easing:
  Default:    cubic-bezier(0.4, 0, 0.2, 1)   — "cinematic"
  Spring:     cubic-bezier(0.34, 1.56, 0.64, 1) — overshoot bounce
  Ease-out:   cubic-bezier(0, 0, 0.2, 1)     — decelerate (enter)
  Ease-in:    cubic-bezier(0.4, 0, 1, 1)     — accelerate (exit)
```

### Sayfa Giriş Animasyonları (Framer Motion)
```javascript
// Fade + Slide Up (Standart Kart Girişi)
initial: { opacity: 0, y: 12 }
animate: { opacity: 1, y: 0 }
transition: { duration: 0.35, ease: [0.4, 0, 0.2, 1] }

// Stagger (Kart Grid'i)
container: { staggerChildren: 0.06 }
child: { opacity: [0, 1], y: [12, 0] }

// Scale In (Modal)
initial: { opacity: 0, scale: 0.96 }
animate: { opacity: 1, scale: 1 }
transition: { duration: 0.25 }

// Slide Left (Drawer/Panel)
initial: { x: '100%' }
animate: { x: 0 }
transition: { type: 'spring', damping: 30, stiffness: 300 }
```

### Micro-Interactions
```
Button Hover:     translateY(-1px) + glow shadow   (200ms)
Button Press:     scale(0.98) + shadow reduce       (100ms)
Card Hover:       translateY(-2px) + shadow elevate  (220ms)
Link Hover:       color → accent + underline slide   (200ms)
Toggle Switch:    thumb translateX + bg color         (200ms, spring)
Checkbox:         scale(0.9→1) + checkmark draw       (250ms)
Input Focus:      border glow expand                   (200ms)
Tab Switch:       indicator slide + content crossfade  (300ms)
Dropdown Open:    scaleY(0.96→1) + opacity + clip      (200ms)
Toast Enter:      slideY(-100%) → 0 + opacity           (350ms, spring)
Toast Exit:       slideY(0) → -100% + opacity           (200ms)
Skeleton:         shimmer gradient slide (2.2s infinite)
```

### Dikkat Kuralları
- `prefers-reduced-motion: reduce` saygı göster — animasyonları 0.01ms yap
- ASLA `width`, `height`, `top`, `left` animate etme (layout thrashing)
- SADECE `transform` ve `opacity` kullan (compositor thread)
- Loading spinner: `animate-spin` (CSS, JS değil)

---

## 16. SIDEBAR TASARIMI

### Expanded State (256px)
```
┌─────────────────────────┐
│  [Logo]  NERYTH         │  ← 56px header, logo + wordmark
│─────────────────────────│
│                         │
│  📊 Dashboard           │  ← Active: accent bg muted, accent text, left bar
│  🔧 Maintenance         │  ← Normal: muted icon, text-1
│  📋 Work Orders         │
│  🏢 Facilities          │
│  👥 Personnel           │
│  📦 Inventory           │
│  🚢 Suppliers           │
│  📖 Manuals             │
│  📱 Devices             │
│                         │
│─────────────────────────│
│  ⚙️ Settings            │  ← Bottom section
│  👤 My Account          │
│  🌙 Theme Toggle        │  ← Light/Dark switch
│  ◀ Collapse             │  ← Sidebar toggle
└─────────────────────────┘

Nav Item (Active):
  background: rgba(var(--n-accent-rgb), 0.10);
  color: var(--n-accent);
  border-left: 3px solid var(--n-accent);
  font-weight: 600;

Nav Item (Hover):
  background: rgba(var(--n-accent-rgb), 0.06);
  color: var(--n-text-0);

Nav Item (Default):
  color: var(--n-muted);
  icon opacity: 0.6;
```

### Collapsed State (72px)
- Sadece ikon, tooltip on hover
- Logo sadece ikon versiyonu
- Transition: width 300ms ease

### Sidebar Arka Plan (Subtle Animasyon)
```css
/* Karanlık dalga efekti — çok hafif */
background: radial-gradient(
  ellipse at 50% 120%,
  rgba(102, 81, 255, 0.04) 0%,
  transparent 70%
);
animation: sidebar-wave 28s ease-in-out infinite;
opacity: 0.055;
```

---

## 17. SAYFA BAZLI TASARIM DİREKTİFLERİ

### A. Login / Register Sayfası
```
Split-Screen Layout:
├── Sol Panel (55%) ─ Showcase
│   - Derin koyu zemin (#06090D → #0B0E18 gradient)
│   - Neryth logo (büyük, accent renk)
│   - Tagline: "Maritime Excellence, Simplified."
│   - 3 adet feature card (glassmorphism, ikon + text)
│     • 🛡️ "Enterprise-grade security"
│     • ⚡ "Real-time fleet monitoring"
│     • 🌍 "Multi-vessel management"
│   - Subtle grid/wave pattern arka plan
│   - Hafif parıltı efekti (accent glow orbs)
│
└── Sağ Panel (45%) ─ Form
    - Beyaz/panel zemin (dark modda: panel renk)
    - Centered form, max-width 380px
    - Logo (küçük) + "Welcome back" başlık
    - Email input + Password input
    - "Forgot password?" link (accent renk)
    - Primary CTA button (full width)
    - Divider: "or continue with"
    - Social login butonları (Google, Microsoft)
    - Alt: "Don't have an account? Sign up" link

Mobile (<768px):
  - Tek kolon, sol panel gizlenir
  - Logo top-center
  - Form centered
```

### B. Dashboard (Ana Sayfa)
```
┌─ Header ────────────────────────────────────────┐
│  Dashboard          [Search 🔍] [🔔] [👤 Avatar]│
│  "Good morning, Kaan" — subtitle muted          │
└─────────────────────────────────────────────────┘

┌─ KPI Row (4 kart, eşit genişlik) ──────────────┐
│ [🚢 47]   [🔧 12]    [⚠️ 3]      [✅ 94%]     │
│ Vessels   Active WO   Critical    Fleet Health  │
│ ▲8%       ▼3%         ▲1          ▲2.1%         │
└─────────────────────────────────────────────────┘

┌─ Ana İçerik (2 kolon) ─────────────────────────┐
│                          │                      │
│  📊 Fleet Health Trend   │  📅 Maintenance      │
│  (Area chart, 6 ay)     │  Calendar            │
│  Gradient fill,          │  (Mini calendar +    │
│  accent + teal lines     │   upcoming list)     │
│                          │                      │
├──────────────────────────┼──────────────────────┤
│                          │                      │
│  📋 Recent Work Orders   │  🔴 Critical Alerts  │
│  (Kompakt tablo,         │  (Timeline list,     │
│   5 item + "View all")   │   color-coded dots)  │
│                          │                      │
└──────────────────────────┴──────────────────────┘

┌─ Bottom Section ────────────────────────────────┐
│  📈 Activity Timeline (son 7 gün, horizontal)   │
│  Tarih bazlı scatter/bar + hover detay          │
└─────────────────────────────────────────────────┘
```

### C. Work Orders Sayfası
```
┌─ Header + Filters ──────────────────────────────┐
│  Work Orders    [+ New Work Order] (Primary CTA) │
│  [All] [Open] [In Progress] [Completed] ← Tab   │
│  [🔍 Search] [📋 Filter ▾] [📊 Sort ▾] [📥 Exp]│
└─────────────────────────────────────────────────┘

Data Table:
  Columns: ID | Title | Vessel | Priority | Status | Assigned | Due Date

  Priority Badge:
    🔴 Critical — danger badge
    🟡 High — warning badge
    🟢 Normal — success badge
    ⚪ Low — neutral badge

  Row actions: hover → [👁️ View] [✏️ Edit] [🗑️ Delete]

  Bulk actions bar: (appears on select)
    "3 selected" [Assign] [Change Status] [Delete]
```

### D. Maintenance Sayfası
```
Split View:
├── Sol (60%) — Maintenance Listesi
│   Filterable table + calendar toggle
│   Maintenance type badges
│   Due date countdown indicators
│
└── Sağ (40%) — Detail Panel (slide-in)
    Glass panel with:
    - Vessel info header
    - Maintenance history timeline
    - Attached documents
    - Action buttons
```

### E. Settings Sayfası
```
Left Nav + Right Content layout:
├── Sol Nav (200px)
│   General
│   Branding
│   Notifications
│   API & Integrations
│   Security
│   Billing
│
└── Sağ Content
    Section cards with:
    - Clear section headers
    - Form groups
    - Toggle switches for on/off settings
    - Save button (sticky bottom)
```

---

## 18. RESPONSIVE BREAKPOINTS

```
Mobile:    < 640px   — Single column, bottom nav, collapsed sidebar
Tablet:    640-1024px — 2 column, sidebar overlay
Desktop:   1024-1440px — Full layout, expanded sidebar
Wide:      > 1440px   — Centered content, max-width 1440px
```

### Mobile Adaptasyonları
- Sidebar → Bottom tab bar (5 ana item)
- KPI kartları → Horizontal scroll (snap)
- Tablolar → Card view'a dönüşür
- Modalar → Full-screen sheet (bottom-up slide)
- Header search → Expandable icon

---

## 19. LOADING & EMPTY STATES

### Skeleton Loading
```css
/* Shimmer gradient */
background: linear-gradient(
  90deg,
  var(--n-panel-alt) 25%,
  var(--n-stroke-soft) 37%,
  var(--n-panel-alt) 63%
);
background-size: 200% 100%;
animation: shimmer 2.2s infinite;
border-radius: 6px;

/* Kart skeleton: 3 satır farklı genişlikte */
.skeleton-line-1: width 60%
.skeleton-line-2: width 80%
.skeleton-line-3: width 40%
```

### Empty State
```
Centered layout:
  [İllüstrasyon/İkon — 64px, muted]
  "No work orders yet" — H3, text-0
  "Create your first work order to start tracking." — Body, text-1
  [+ Create Work Order] — Primary CTA
```

### Error State
```
  [⚠️ İkon — crit renk]
  "Something went wrong" — H3
  "We couldn't load the data. Please try again." — Body
  [Retry] — Secondary button
  [Contact Support] — Text link
```

---

## 20. TOAST / NOTIFICATION SİSTEMİ

```css
/* Toast Container — Sağ üst köşe */
position: fixed;
top: 16px;
right: 16px;
z-index: 9999;
display: flex;
flex-direction: column;
gap: 8px;

/* Toast Item */
Glass panel styling +
padding: 12px 16px;
border-radius: 10px;
min-width: 320px;
max-width: 420px;
display: flex;
align-items: flex-start;
gap: 10px;

/* Sol kenar renk şeridi */
border-left: 3px solid var(--toast-color);

/* Varyantlar */
success: border-left-color: var(--n-success)
warning: border-left-color: var(--n-warn)
error:   border-left-color: var(--n-crit)
info:    border-left-color: var(--n-accent)

/* Auto-dismiss: 5 saniye, progress bar altta */
```

---

## 21. DARK / LIGHT MODE GEÇİŞ ANİMASYONU

```css
/* Tüm elementlere geçiş ekle */
*, *::before, *::after {
  transition:
    background-color 300ms cubic-bezier(0.4, 0, 0.2, 1),
    border-color 300ms cubic-bezier(0.4, 0, 0.2, 1),
    color 200ms cubic-bezier(0.4, 0, 0.2, 1),
    box-shadow 300ms cubic-bezier(0.4, 0, 0.2, 1);
}

/* Tema toggle butonu */
Theme toggle:
  Sun/Moon ikon ile,
  Geçişte ikon rotate(180deg) + scale(0→1)
  Circular reveal efekti (opsiyonel, premium)
```

---

## 22. İKON SİSTEMİ

```
Kütüphane: Lucide React (tutarlılık, hafiflik)
Stroke width: 1.75 (default 2'den biraz ince — premium his)
Boyutlar:
  16px — inline, badge, compact
  18px — button, nav item
  20px — section header, standalone
  24px — stat card, feature highlight
  32px — empty state, hero

Renk:
  Default: var(--n-text-1) / currentColor
  Active:  var(--n-accent)
  Muted:   var(--n-muted)

Sık Kullanılan İkonlar:
  Navigation: LayoutDashboard, Wrench, ClipboardList, Building2, Users, Package, Ship, BookOpen, Smartphone
  Actions: Plus, Pencil, Trash2, Eye, Download, Upload, Search, Filter, MoreHorizontal
  Status: CheckCircle2, AlertTriangle, XCircle, Clock, ArrowUpRight, ArrowDownRight
  UI: ChevronDown, ChevronRight, X, Menu, Sun, Moon, Bell, Settings, LogOut
```

---

## 23. TASARIM KONTROL LİSTESİ

Her sayfa/bileşen için şunları kontrol et:

- [ ] Light ve Dark mode'da okunabilir mi? (Kontrast oranı WCAG AA: 4.5:1 text, 3:1 UI)
- [ ] Hover, focus, active, disabled state'leri tanımlı mı?
- [ ] Spacing 8px grid'e uygun mu?
- [ ] Glassmorphism arka plana karşı okunabilir mi?
- [ ] Animasyonlar `prefers-reduced-motion` saygı gösteriyor mu?
- [ ] Mobile responsive mi?
- [ ] Loading/skeleton state'i var mı?
- [ ] Empty state tasarımı var mı?
- [ ] Error state tasarımı var mı?
- [ ] Keyboard navigation çalışıyor mu? (Focus ring görünür)
- [ ] Font tabular-nums kullanıyor mu? (Sayısal veriler için)
- [ ] Border-radius tutarlı mı? (Sistem değerlerinden)

---

## SONUÇ

Bu prompt, Neryth'i Linear/Vercel/Stripe seviyesinde premium bir SaaS ürünü yapmak için gerekli tüm detayları içermektedir. Her piksel, her geçiş, her renk tonu bilinçli bir tasarım kararıdır. Uygulamada öncelik sırası:

1. **Tipografi & Renk** — İlk izlenim burada oluşur
2. **Spacing & Layout** — Nefes alan, rahat bir arayüz
3. **Glassmorphism & Shadows** — Derinlik ve premium his
4. **Animasyonlar** — Canlılık ve profesyonellik
5. **Detaylar** — İkon, badge, loading state'ler

> "God is in the details." — Mies van der Rohe
