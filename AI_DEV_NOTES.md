# Ship Maintenance Tracking System - AI Development Notes

> This file records decisions, technical choices, and future work during project development.  
> Purpose: Maintain project context for continuity with different AI models or developers.

---

## 📅 Project Start: 2026-02-07

### Core Characteristics
- **Target Sector:** Maritime
- **Users:** Ship engineers, captains, technical superintendents, auditors
- **Critical Requirements:**
  - Offline capability (mandatory)
  - On-premise deployment support
  - Audit trail and traceability
  - Document management (PDF, photos)

---

## 🏗️ Architectural Decisions (FINALIZED)

| Topic | Decision | Date | Rationale |
|-------|----------|------|-----------|
| App Type | **Electron** | 2026-02-07 | Full offline, file system access |
| Backend | **Node.js + Express + TS** | 2026-02-07 | Team familiarity, ecosystem |
| Frontend | **React + TypeScript** | 2026-02-07 | Component library, TS support |
| Server DB | **PostgreSQL** | 2026-02-07 | Robust, proven, good ORM |
| Client DB | **SQLite (embedded)** | 2026-02-07 | True offline on vessels |
| UI Language | **English only** | 2026-02-07 | International maritime standard |
| ORM | **Prisma** | 2026-02-07 | Type safety, migrations |
| Auth | **JWT** | 2026-02-07 | Stateless, works offline |
| Deployment | **Local/On-premise** | 2026-02-07 | Company-controlled |

### Why Electron over PWA?
- Ships need REAL offline capability, not just cached pages
- Need to read/write local files (documents, photos)
- SQLite embedded for full database functionality offline
- PWA would be limited to browser storage constraints

---

## 🚧 Teknik Borçlar (Technical Debt)
*Henüz yok - proje başlangıcında*

---

## 📋 İleride Yapılacaklar (Backlog)
- [ ] Lisanslama modeli kararı
- [ ] Mobile app gereksinimi değerlendirmesi
- [ ] Multi-language desteği (EN/TR)
- [ ] Klas kuruluşları entegrasyonu araştırması

---

## 🔄 Sürüm Geçmişi
| Tarih | Değişiklik | Karar Veren |
|-------|------------|-------------|
| 2026-02-07 | Proje başlatıldı | Kullanıcı + AI |
