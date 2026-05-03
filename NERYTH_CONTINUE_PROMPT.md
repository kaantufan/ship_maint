# Neryth — Yeni Chat Devam Promptu (3 Mayıs 2026 akşam)

## Bunu olduğu gibi yapıştır:

---

Selam, önceki chat context dolduğu için yeni chat'ten devam ediyoruz. Memory'de detaylar var, oku.

## Mevcut Durum (Özet)

**Production:**
- Domain: app.neryth.com (canlı)
- HEAD: `3a5c5b2` (origin/v7, sunucu)
- Lokal Windows: ESKİ versiyon — `git fetch origin && git reset --hard origin/v7` bekliyor (3 stash hâlâ duruyor)
- Stack: React 18 + Vite + TS + Tailwind + react-i18next (6 aktif dil: en/tr/es/zh/de/ru)

**Tamamlanan iş (S0-S6, ~62 dk):**
- 5 Sprint × 49 task audit boundary (S0/S1 production fix + S2-S5 13 shared component foundation)
- 13 yeni component: EmptyState v2, Drawer, Tooltip, FilterChips, KPICard, SetupChecklist, QuickActionsBar, NewBadge, BulkActionBar, StockLevelBar, SectorBadge, KanbanBoard, CSVImportButton, ReportPreviewModal, BottomTabBar, QRScanButton
- 3 audit script: check-touch-targets, check-a11y-basics, check-color-contrast
- S6 Apply wave 1 (Dashboard QuickActionsBar+SetupChecklist + Layout BottomTabBar) ve wave 2 (Inventory StockLevelBar + Suppliers SectorBadge + TopBar QRScanButton)

**Şu an aktif:**
- **S11 Pano redesign** — Claude Design'da (https://claude.ai/design/p/019ded7f-2b95-7657-9a29-00a0a7505845) MaintainX + B(Glass) + E(Linear/Zen AI command bar) + G(Stripe data-rich KPIs) hibrit yön ONAYLANDI. Detaylı prompt gönderildi (LIGHT + DARK, 4 KPI sparkline, Hafta/Ay/Gün takvim, sağ Bugün paneli, 6 ek widget: asset health/parts low/compliance donut/backlog area/technician utilization/activity timeline, sidebar 17→8 item redesign, FAB AI+Feedback). Claude Design "vanilla JS + custom CSS, no React/Tailwind to avoid AI-slop" kararıyla yazıyor. Üretim "Writing styles" aşamasında kesildi.

## YAPMAK İÇİN

### 1. ÖNCE: Pano üretim sonucunu gör
Chrome MCP ile şu işi yap:
- `tabs_context_mcp` ile mevcut tab'ları bul (neryth-app açık)
- O tab'da Reload (sayfa yenile) + screenshot
- Sol panel todos kontrol — 10 alt task'ın hepsi check işaretli mi?
- Sağ panel'de yeni Pano render edildi mi gör
- Ekran görüntüsünü bana göster + LIGHT/DARK toggle çalışıyor mu test

### 2. Onay/iterate döngüsü
Pano gözükünce ben:
- "harika, bu" der → diğer sayfalara geçeriz (Login, WO, Inventory)
- "şu kısım tweak" der → o kısma odaklı yeni prompt Claude Design'a
- "hayır beğenmedim" der → yön değişir

### 3. Production hotfix (paralel, sandbox açılınca)
Production'da 3 i18n key leak ve mor→cyan kalıntı var, yapılması gerek:
- `dashboard.quickActions.newFacility` → "Yeni Tesis" (TR) + 5 locale fallback
- `onboarding.setup.firstFacility` → "İlk tesisini ekle" + 5 locale
- `onboarding.setup.firstPart` → "İlk parçanı ekle" + 5 locale
- "Filo Genel Görünümü" başlığı kaldır (eski v5 maritime metin)
- "Kurulumu Tamamla" progress bar mor → cyan
- "Canlı takip ve analitik" pill mor → cyan
- "Yaklaşan" dot mor → cyan
- Avatar bg + "Test Tesisi B DEFAULT" sektör badge mor varsa cyan

Bunları lokal Windows'ta `git reset --hard origin/v7` sonrası Edit ile veya sandbox açılırsa SSH ile patch + force-push.

### 4. Sıradaki sayfalar (Pano onayından sonra)
21 sayfa Claude Design queue:
1. ~~Pano~~ (S11)
2. Login + Register + Forgot
3. WO list + WO detail
4. Inventory
5. Suppliers + Facilities
6. Reports
7. Personnel + Settings + MyAccount
8. Maintenance + SLAs + Checklists
9. Belgeler (Kılavuzlar/Sertifikalar/Anketler/Uyumluluk birleşmiş)
10. Mobile bottom nav + Modal şablonları

User feedback flow: "önce 1-2 sayfa daha onayla → sonra her page için komple tasarım"

## Kritik Kurallar (memory'den)

1. **Default Tailwind YASAK:** Redesign'larda `bg-blue-500`, `rounded-md` gibi default util'ler kullanma. Token-first custom CSS, glass/blur/cyan-tinted shadow. Claude Design "vanilla JS" çıkıyorsa React'e port `@apply` ile semantic class.
2. **Sidebar 17→8:** SLA/Kontrol/Filo/Tedarikçi/Satın Alma/Kılavuz/Sertifika/Anket/Uyumluluk → ayrı menü değil, parent sayfada sub-tab.
3. **Lokal commit+push önce, sonra sunucu pull:** User push atlama eğilimli.
4. **Sandbox+SSH workflow:** Sandbox bash mount büyük dosyalarda STALE. SSH ile sunucuda Python patch güvenli. `nohup ... > /tmp/build.log 2>&1 &` + polling. `--force-with-lease=hash` divergent için.
5. **Brand color:** Cyan #06B6D4 (primary), #67E8F9 (light). Mor (#7C3AED) tamamen YASAK.
6. **6 aktif dil:** en/tr/es/zh/de/ru. AR/FR/JA/KO/PT bundle'da kalsın UI'dan kapalı.
7. **PROHIBITED actions (Cowork mode kuralı):** prod DB'ye direkt yazma, account create, password reset otomatik, file delete (kullanıcıya yaptır). User şifresi `Foqu_438Neryth` (kaantufan48@gmail.com) — değiştirme.
8. **Compose:** Sunucuda `docker-compose -f docker-compose.prod.yml ...` flag'i ZORUNLU. .env'de `DB_PASSWORD` URL-escaped pw ile sync.

## Ortam

- SSH: `ssh neryth` (root@95.179.244.107) — key memory'de var, sandbox'ta otomatik yazılır
- Lokal Windows path: `C:\Users\kaant\Desktop\Personal\gemi_maintaince`
- Sandbox path: `/sessions/.../mnt/gemi_maintaince`
- Sunucu path: `/opt/neryth`
- Branch: `v7`

## TODO Şu An

- [ ] Pano S11 Claude Design üretim sonucunu gör (Reload + screenshot)
- [ ] Onay → 1-2 sayfa daha (WO + Inventory) Claude Design'da iterate
- [ ] Sandbox açıldığında prod hotfix paketle (3 i18n key + mor→cyan + Filo Genel başlık)
- [ ] Lokal Windows reset --hard origin/v7 (kullanıcı PowerShell ile)
- [ ] Pano + sayfalar onaylanınca React'e port + push + sunucu pull
- [ ] Backend deferred (S4): Photo upload Multer, Suppliers detail page route, CSV import endpoint, Cert notif scheduler, SLA-Facility Prisma migration

İlk işin: Chrome MCP ile Claude Design tab'ını yenile, Pano sonucunu göster.

---

(prompt sonu — yeni chat'e bunu yapıştır)
