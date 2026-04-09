# Neryth V6 — Comprehensive Deficiency Report
**Date:** 2026-04-09
**Tested by:** Chrome browser user testing (admin account: ops.admin@demo.com)
**Environment:** localhost:5173 (frontend) + localhost:3001 (backend)

---

## CRITICAL BUGS (App-Breaking)

### BUG-001: `/facility-setup` page crashes — SectorPicker TypeError
- **Severity:** CRITICAL
- **Page:** `/facility-setup` (FacilitySetup.tsx → SectorPicker.tsx)
- **Error:** `TypeError: key.replace is not a function` at `formatSectorName()` in SectorPicker.tsx:59
- **Root Cause:** The API endpoint `/facilities/sectors` returns non-string values (likely objects or numbers). `formatSectorName(key)` calls `key.replace(/_/g, ' ')` which fails because `key` is not a string.
- **Impact:** Entire Facility Setup page is unusable — crashes to ErrorBoundary. Admins cannot assign sectors to facilities, which is the core V6 feature.
- **Fix:** Either fix the API to return string[] of sector keys, or add type coercion: `String(key).replace(...)` in formatSectorName.
- **Console errors:** 8 related errors logged (duplicated from React retry).

---

## i18n DEFICIENCIES (English text that should be Turkish)

### Systematic i18n Gap
The app has partial Turkish translation. Some pages are well-translated (Dashboard, Reports tabs, Settings tabs) but many pages have English-only UI text. Turkish special characters are also missing in some translated strings.

### Per-Page i18n Issues:

#### Dashboard
- ✅ Title "Filo Genel Görünümü" is Turkish (but hardcoded to maritime/fleet — should be dynamic per sector)
- ✅ KPI labels Turkish: TOPLAM GEMİ, AKTİF İŞ EMİRLERİ, KRİTİK UYARILAR, FİLO SAĞLIĞI
- ✅ "Takvim", "Son Aktiviteler", "Kritik Dikkat", "İşlem Merkezi", "Gelen kutusu boş." — Turkish
- ❌ "vs last month", "vs last week", "needs attention" — English
- ❌ "Overdue", "Upcoming", "Today" (calendar legend) — English
- ❌ "PLANNED" status badges — English

#### Inventory
- ✅ Title "Envanter" — Turkish
- ❌ Subtitle "Stock tracking and management" — English
- ❌ Column headers: ITEM, PART NO, STOCK, MIN., UNIT, LOCATION, SUPPLIER — all English
- ❌ Filter buttons "Low Stock", "Shortage Only" — English
- ❌ Search placeholder "Search inventory..." — English
- ❌ No facility filter dropdown (unlike Work Orders page)

#### Suppliers
- ❌ Title "Suppliers" — English (should be "Tedarikçiler")
- ❌ "1 suppliers registered" — English + grammatical error (should be "1 supplier")
- ❌ No Turkish translation at all on this page

#### Manuals
- ❌ Title "Manuals" — English (should be "Kılavuzlar")
- ❌ Subtitle "Technical documents and user guides" — English
- ❌ Search placeholder "Search manuals..." — English
- ❌ "All" filter tab — English
- ❌ "Download" button — English
- ❌ "General" category tag — English

#### Personnel
- ✅ Title "Personel Yonetimi" — Turkish (but missing special chars: should be "Yönetimi")
- ✅ Subtitle "Kullanicilar ve yetkilendirme" — Turkish (but should be "Kullanıcılar")
- ❌ "Coklu Sec" — should be "Çoklu Seç"
- ❌ "Sifre Sifirla" — should be "Şifre Sıfırla"
- ❌ Tip "Double-click any name or email to edit inline" — English
- ❌ "Unverified" badge — English
- ❌ "Approval Authorized" badge — English
- ❌ "Technician" role badges — English
- ❌ Breadcrumb "Personnel" — English

#### Settings
- ✅ Title "Ayarlar" — Turkish
- ✅ Tabs: Tesis Türleri, Rütbeler, Bakım Türleri, Terminoloji, Dil, Marka, API ve Entegrasyonlar — all Turkish
- ❌ "81 facility type(s) defined" — English
- ❌ "5 rank(s) defined" — English
- ❌ Column headers "Name", "Description", "Level", "Permissions" — English
- ❌ Permission badges (MAINTENANCE_VIEW, Create Maintenance, etc.) — English
- ❌ Breadcrumb "Settings" — English

#### My Account
- ❌ Title "My Account" — English (entire page is English)
- ❌ "Assigned Facilities", "Assigned Parts", "Password", "Change Password", "My Recent Activities" — all English
- ❌ "No assigned facility", "No assigned part", "No maintenance records found." — English
- ❌ "System Administrator" role label — English

#### Reports
- ✅ Title "Raporlar" — Turkish
- ✅ Tabs: Rapor Oluştur, Kayıtlı Raporlar, Zamanlanmış Raporlar — Turkish
- ✅ "Tarih Aralığı", "Son 30 Gün", "Son 90 Gün", "Yılbaşından Bugüne", "Geçen Yıl" — Turkish
- ❌ "Facility" label — English (should be "Tesis")
- ❌ "All Facilities" dropdown — English
- ❌ Breadcrumb "reports" — English (lowercase)

#### Device Management
- ❌ Title "Device Management" — English (entire page is English)
- ❌ "Manage devices connected to your account" — English
- ❌ "Session Security" + description text — English

#### Pricing
- ❌ Title "Plans and Pricing" — English (entire page is English)
- ❌ Plan names: Basic, Pro, Enterprise — English
- ❌ All feature descriptions — English
- ❌ "Choose Plan", "Contact Us" buttons — English
- ❌ FAQ section entirely in English
- ❌ "Frequently Asked Questions" — English

#### Notifications Panel
- ❌ "Notifications" title — English
- ❌ "Mark all read" — English
- ❌ "All", "Unread", "Critical" filter tabs — English
- ❌ Notification content/descriptions — English

#### Chat/AI Panel
- ❌ "Help Assistant" title — English
- ❌ "Help", "Manual" tab labels — English
- ❌ "Ask me anything abo..." placeholder — English

#### User Dropdown Menu
- ❌ Menu text cut off ("Dem...", "Syste...") — layout overflow issue

#### Breadcrumbs (Global)
- ❌ Many breadcrumbs are in English: "Settings", "Personnel", "reports", "devices", "pricing", "Inventory", "Suppliers", "Manuals"

---

## UI/UX DEFICIENCIES

### UX-001: Dashboard title hardcoded to Maritime sector
- **Issue:** "Filo Genel Görünümü" (Fleet Overview) is maritime-specific. Should dynamically reflect the current facility's sector.
- **Also:** "TOPLAM GEMİ" (Total Ships) KPI label is maritime-specific.

### UX-002: Turkish special characters missing in translations
- **Affected strings:** "Yonetimi" → "Yönetimi", "Kullanicilar" → "Kullanıcılar", "Sifre" → "Şifre", "Sifirla" → "Sıfırla", "Coklu" → "Çoklu", "Sec" → "Seç"
- **Impact:** Looks unprofessional for Turkish users.

### UX-003: User dropdown menu overflow
- **Issue:** The user profile dropdown in the top-right header overflows off-screen. Username "Demo Operations Admin" and role "System Administrator" are truncated.
- **Fix:** Adjust dropdown positioning or max-width.

### UX-004: All facilities show "GENERAL" sector badge
- **Observation:** All 3 facilities (MV Marmara Star, Istanbul Maintenance Workshop, Tuzla Shore Office) display "GENERAL" sector — no sector has been assigned. This is expected since Facility Setup is broken (BUG-001), but once fixed, demo data should have sectors assigned.

### UX-005: Admin user shows "No assigned facility" on My Account
- **Issue:** Admin user (SUPER_ADMIN) shows "No assigned facility" on the My Account page. Admins have implicit access to all facilities — the page should reflect this rather than showing an empty state.

### UX-006: Chat panel partially cut off
- **Issue:** The AI Help Assistant floating panel in the bottom-right corner is partially obscured/small. The tab labels ("Help", "Ma...") are truncated.

### UX-007: Pricing plan descriptions are fleet-specific
- **Issue:** Plan descriptions say "for small fleets", "for mid-size fleets", "for large fleets and corporate groups" — these are maritime-specific. Should be generic or dynamic per sector.

### UX-008: "1 suppliers registered" grammatical error
- **Issue:** English grammar: should be "1 supplier registered" (singular).

---

## BACKEND/DATA DEFICIENCIES

### BE-001: embed-document endpoint is a placeholder
- **File:** `backend/src/routes/ai.ts`
- **Issue:** POST `/ai/embed-document` returns `{ success: true, status: 'queued' }` without actually processing. No BullMQ job is created.
- **Impact:** Document embedding for RAG doesn't work.

### BE-002: pgvector disabled locally
- **Issue:** pgvector extension commented out in schema.prisma for local dev compatibility. AI embedding features (vector search, similarity) won't work in dev.
- **Mitigation:** This is a known workaround. Needs to be re-enabled for production deployment.

### BE-003: externalApi.ts IPv6 rate limiter warning
- **Issue:** express-rate-limit logs a validation error related to IPv6 address handling. Non-blocking but generates noise in logs.

### BE-004: PersonalAssistant greeting component English-only
- **File:** `frontend/src/components/PersonalAssistant.tsx`
- **Issue:** 4 quick action card labels are hardcoded in English, not using i18n.

---

## SUMMARY BY SEVERITY

| Severity | Count | Description |
|----------|-------|-------------|
| CRITICAL | 1 | Facility Setup page crash (BUG-001) — blocks V6 core feature |
| HIGH | 1 | Massive i18n gaps — ~60% of pages have English-only text |
| MEDIUM | 8 | UX issues (dropdown overflow, sector badges, admin display, chat panel, etc.) |
| LOW | 4 | Backend placeholders, pgvector disabled, grammatical errors |

### Priority Fix Order:
1. **BUG-001** — Fix SectorPicker crash (5 min fix)
2. **i18n sweep** — Add Turkish translations for all missing pages (major effort)
3. **UX-002** — Fix Turkish special characters in existing translations
4. **UX-001/UX-007** — Make sector-specific text dynamic
5. **UX-003** — Fix user dropdown overflow
6. **UX-005** — Fix admin "No assigned facility" display
7. **UX-006** — Improve chat panel sizing
8. **BE-001** — Wire up embed-document with BullMQ (if AI features are in scope)

---

**Total pages tested:** 16 (Dashboard, Fleet, Facilities, Facility Detail, Work Orders, Maintenance, My Facilities, Facility Setup, Inventory, Suppliers, Manuals, Personnel, Settings, My Account, Reports, Devices, Pricing)
**Components tested:** Notifications panel, Chat/AI panel, User dropdown, Facility selector, Breadcrumbs
**Console errors found:** 8 (all from SectorPicker crash)
**Failed API calls:** 0
