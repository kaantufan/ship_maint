# Neryth Conductor — Otomatik İyileştirme Sistemi (V1)

> Saat başı yerine **2 saatte bir** uyanan bir orchestrator. 6 track. Akıllı skip. Auto-pause. Kaan uyurken usage yemez, sabaha kadar olgun plan üretir.

**Yaratıldı:** 2026-05-12
**Yazar:** Claude (Cowork)
**Kullanıcı:** Kaan Tufan
**Hedef:** Sabah 8 civarı uyandığında 6 track için karar verilebilir, deploy edilebilir planlar hazır olsun.

---

## 1. Üst Seviye Mimari

```
┌─────────────────────────────────────────────────────────┐
│ SCHEDULER (cron */120 dk)                               │
│ Her 2 saatte 1 Conductor'u uyandırır                    │
└───────────────────┬─────────────────────────────────────┘
                    │
                    ▼
┌─────────────────────────────────────────────────────────┐
│ CONDUCTOR (Layer 3 — Continuous Improvement)            │
│                                                         │
│ 1. .conductor/state.json oku                            │
│ 2. Her track için "vakti gelmiş mi + delta var mı?" sor │
│ 3. Vakti gelen track'leri SIRAYLA çalıştır (paralel YOK)│
│ 4. Her track sonu state güncelle                        │
│ 5. Decision queue'ya yeni karar var mı? → AUTO-PAUSE    │
│ 6. Dashboard artifact'ını refresh et                    │
│ 7. Memory'e decision_pending_* dosyaları yaz            │
└─────────┬───────────────────────────────────────────────┘
          │
          ▼ (delege, mevcut Layer 2 agent'ları kullan)
┌─────────────────────────────────────────────────────────┐
│ 6 TRACK                                                 │
│                                                         │
│ T1. test_optimizer    → neryht_tester + neryth_analyst  │
│ T2. sec_auditor_cia   → neryth_cybersec                 │
│ T3. ux_council        → neryth_ux + 4 perspektif sub    │
│ T4. file_tree_curator → neryth_analyst (ONE-SHOT)       │
│ T5. db_architect      → neryth_analyst (Prisma+pgvector)│
│ T6. feature_scout     → 5 paralel scout + 1 curator     │
└─────────────────────────────────────────────────────────┘
```

---

## 2. State Machine — `workspace/.conductor/state.json`

```json
{
  "version": 1,
  "schedule": {
    "started_at": "2026-05-12T22:00:00+03:00",
    "last_run_at": null,
    "next_run_at": "2026-05-12T22:00:00+03:00",
    "paused": false,
    "pause_reason": null,
    "total_runs": 0
  },
  "tracks": {
    "test_optimizer":   { "cadence_h": 6,  "last_run": null, "last_delta": null, "status": "idle", "next_eligible_at": null },
    "sec_auditor_cia":  { "cadence_h": 8,  "last_run": null, "last_delta": null, "status": "idle", "next_eligible_at": null },
    "ux_council":       { "cadence_h": 12, "last_run": null, "last_delta": null, "status": "idle", "next_eligible_at": null },
    "file_tree_curator":{ "cadence_h": null, "one_shot": true, "completed": false, "status": "pending" },
    "db_architect":     { "cadence_h": 12, "last_run": null, "last_delta": null, "status": "idle", "next_eligible_at": null },
    "feature_scout":    { "cadence_h": 12, "last_run": null, "last_delta": null, "status": "idle", "next_eligible_at": null }
  },
  "decisions_pending": [],
  "reports": {
    "test_optimizer":   "reports/conductor/test/<timestamp>.md",
    "sec_auditor_cia":  "reports/conductor/sec/<timestamp>.md",
    "ux_council":       "reports/conductor/ux/<timestamp>.md",
    "file_tree_curator":"reports/conductor/filetree/REPORT.md",
    "db_architect":     "reports/conductor/db/<timestamp>.md",
    "feature_scout":    "reports/conductor/feature/<timestamp>.md"
  }
}
```

### Akıllı Skip Algoritması

Her track çağrılmadan önce Conductor şu kontrolü yapar:

```
SKIP_IF:
  - track.status == "running" (önceki run hâlâ devam ediyor — race condition)
  - track.completed == true (one-shot tamamlanmış)
  - now() < track.next_eligible_at (cadence dolmamış)
  - schedule.paused == true (decision bekleniyor)
  - git_head_unchanged AND no_new_dependencies AND no_new_reports
    (codebase'de hiç değişiklik yok, run boşa gider)

RUN_IF: hiçbiri tetiklenmiyorsa
```

**git_head_unchanged check:** Her track son run'da gördüğü `git rev-parse HEAD`'i state'e yazar. Yeni run'da farklıysa delta var → çalış.

### Cadence Tablosu

| Track | Cadence | Gerekçe |
|-------|---------|---------|
| test_optimizer | **6h** | Test plan diff'leri yavaş değişir, 24 saatte 4 kez |
| sec_auditor_cia | **8h** | Sec audit pahalı + critical-path, 24 saatte 3 kez |
| ux_council | **12h** | 5 agent debate çok pahalı, günde 2 kez (sabah + akşam) |
| file_tree_curator | **ONE-SHOT** | Tek seferlik rapor, tamamlanınca inhibit |
| db_architect | **12h** | Schema yavaş değişir |
| feature_scout | **12h** | Internet research + competitor sweep pahalı |

12 saatlik uyku penceresinde **maksimum 6 run**, her run'da ortalama 2-3 track aktif → toplam ~12-18 track execution. Çok daha sağlıklı yük.

---

## 3. Auto-Pause Kuralları

Schedule kendi kendini durdurur:
1. **Decision pending sayısı ≥ 3** → "çok karar birikti, çalışmaya devam etmek mantıksız"
2. **Aynı track 3 run üst üste fail** → "bir şey kırıldı, müdahale lazım"
3. **API rate limit yaklaşıldı** → "usage koruması"
4. **User manuel pause flag'i** → `.conductor/pause` dosyası varsa

Auto-pause olunca:
- `state.json`'da `paused = true`, `pause_reason` yazılır
- Memory'e `decision_pending_conductor_paused.md` eklenir
- Dashboard artifact üstünde kırmızı uyarı çıkar
- Sonraki schedule run **state'i okur ve hemen exit eder** (token yemez)

Resume: Kaan bir conversation'da "Conductor'ı resume et" der → manuel flag clear.

---

## 4. Track Detayları

### T1. test_optimizer (Senior SWE)

**Amaç:** Mevcut test suite'inin hangi noktada zayıf olduğunu, hangi yeni testlerin yazılması gerektiğini, hangi flaky testlerin yeniden yazılması gerektiğini sürekli analiz et. Coverage gap'leri ve regression risk'leri çıkar.

**Yetki:** READ-ONLY. Kod yazmaz, sadece plan üretir.

**Skill:** `.claude/skills/conductor_test_optimizer/SKILL.md`

**Çağırdığı agent'lar:**
- `neryth_analyst` — kod analizi (mevcut tested-vs-untested ratio)
- `neryht_tester` — production gate kriterleri
- `general-purpose` agent — web research ("CMMS test patterns 2026")

**Çıktı:** `reports/conductor/test/YYYY-MM-DD_HH.md`
- Coverage heatmap (modül başına yüzde + son run delta)
- En riskli 10 untested path
- Flaky test listesi (son 30 günde 2+ fail)
- Önerilen yeni 5-10 test (kod örneği dahil)
- Optimizasyon: paralel çalıştırma, fixture reuse, snapshot strateji

**Success criteria:**
- Her rapor en az 1 ACTIONABLE öneri içerir
- Kod örnekleri çalışabilir (tsc compile)

**Decision triggers:**
- Kritik path'lerde >40% coverage gap → "bu modülde test sprint açalım mı?"
- Flaky test sayısı >5 → "CI hattını bloklayan testleri quarantine'e alalım mı?"

---

### T2. sec_auditor_cia (CIA-Level Cybersecurity)

**Amaç:** Confidentiality / Integrity / Availability triad ekseninde son derece detaylı güvenlik testi planı. OWASP Top 10, OWASP API Top 10, OWASP LLM Top 10, multi-tenant isolation, RBAC bypass, JWT abuse, RAG poisoning, prompt injection, supply chain.

**Yetki:** READ-ONLY. Plan + öncelikli fix önerileri.

**Skill:** `.claude/skills/conductor_sec_auditor_cia/SKILL.md`

**Çağırdığı agent'lar:**
- `neryth_cybersec` — mevcut Layer 2 sec engineer (kendi 14-step playbook'u var)
- `general-purpose` — CVE tarama (npm audit, prisma, ollama, pgvector)
- Web research — son 30 günün multi-tenant SaaS exploit raporları

**Çerçeve (CIA):**
- **Confidentiality:** Tenant data leak, JWT secrets, .env exposure, RAG cross-tenant retrieval, vector embedding leak
- **Integrity:** SQL injection (Prisma raw), CSRF, mass assignment, race condition (audit log), file upload validation
- **Availability:** DDoS, rate limit bypass, AI rate limit (gpt-4o-mini 5/min 100/day), worker queue flood, Ollama model lock

**Çıktı:** `reports/conductor/sec/YYYY-MM-DD_HH.md`
- CIA matris (her dimensiyonda P0/P1/P2/P3 bulgular)
- OWASP/NIST mapping
- Spesifik exploit POC (kod örneği, **yapma** ama nasıl yapılabileceği)
- Detaylı fix planı (commit-by-commit roadmap)
- Compliance gap (KVKK, GDPR, SOC 2 readiness)

**Decision triggers:**
- Yeni P0 bulgu → "deploy bloklayalım mı?"
- CVE >9.0 score bağımlılık → "üst sürüme geçelim mi?"

---

### T3. ux_council (4 Perspektif + 1 Moderatör)

**Amaç:** UI/UX kararlarını tek bir designer'ın gözünden değil, 4 farklı persona'nın oturumda tartışmasından ve 1 moderatörün karar bağlamasından elde et. Her perspektif önce internet research yapar (rakip CMMS, design system trendleri, accessibility standartları), sonra debate'e gelir.

**5 Agent:**

| Rol | Bakış Açısı | Web Research Konusu |
|-----|-------------|---------------------|
| **MINIMALIST** | Steve Krug, Don't Make Me Think. Az tıklama, açık hiyerarşi. | Linear, Notion, Vercel dashboards 2026 |
| **POWER USER** | Keyboard shortcut, command palette, bulk action, density. | Superhuman, Raycast, Arc browser |
| **MOBILE FIRST** | Field technician kullanır, kirli el, tek el, offline-leaning. | UpKeep, MaintainX, Fiix mobile flows |
| **ACCESSIBILITY** | WCAG 2.2 AA, screen reader, kontrast, motor disability. | a11y reports 2026, ARIA practices |
| **MODERATÖR** | 4 perspektifi dinler, çatışmaları çözer, **TEK karar verir**. | Trade-off literature, design ops |

**Akış:**
1. Conductor moderator'ı çağırır
2. Moderator gündem belirler (örn: "Pano sayfası 3 hafta sonra revize edilecek, ne yapalım?")
3. 4 perspektif paralel internet research (her biri 3-5 web fetch)
4. Her biri 1 sayfalık argüman yazar (`reports/conductor/ux/<topic>/<role>.md`)
5. Moderator argümanları okur, çatışma matrisi çıkarır
6. Moderator final karar + uygulama planı yazar (`reports/conductor/ux/<topic>/DECISION.md`)

**Yetki:** READ-ONLY. Sadece plan + mockup spec.

**Skill:** `.claude/skills/conductor_ux_council/SKILL.md`

**Çağırdığı agent'lar:**
- 4× `general-purpose` agent (her biri 1 perspektif, paralel)
- 1× `Plan` agent (moderator)
- `neryth_ux` — final spec'i mevcut design system'a haritalama

**Decision triggers:**
- Moderator "iki yol arasında insan kararı lazım" derse → pause + user-input

---

### T4. file_tree_curator (TEK SEFERLİK)

**Amaç:** Workspace root'ta dağınık 50+ markdown/HTML/JSON/bak dosyasını sınıflandır, önerilen yeni tree'yi rapor olarak yaz. **Dosya taşımaz** — sadece "şuradaki dosya buraya taşınmalı" listesi.

**Yetki:** READ-ONLY.

**Skill:** `.claude/skills/conductor_file_tree_curator/SKILL.md`

**Çağırdığı agent:** `neryth_analyst` (codebase analizi)

**Akış:**
1. `git ls-files` ile tam dosya listesi
2. Her dosyayı kategorize et:
   - `docs/active/` — şu an kullanılan
   - `docs/archive/` — geçmiş referans (NERYTH_SPRINT_*_COMPLETE.md gibi)
   - `reports/` — audit raporları
   - `plans/` — sprint planları
   - `legacy/` — .bak, V5, eski landing v1
   - `infra/` — Dockerfile, Caddyfile (zaten yerinde, dokunma)
3. Çıktı: `reports/conductor/filetree/REPORT.md`
   - Mevcut tree (tree komutu çıktısı)
   - Önerilen tree
   - Dosya bazlı taşıma matrisi: `src → dest → reason`
   - Risk listesi (import path kıran taşımalar)
   - Onay sonrası uygulama scripti (`reports/conductor/filetree/apply.sh`)

**Tamamlandığında:** `state.tracks.file_tree_curator.completed = true` → bir daha çalışmaz.

**Decision trigger:** TEK BİR rapor sonrası mutlaka → "raporu uygula mı?"

---

### T5. db_architect (Optimal DB Yapısı)

**Amaç:** Mevcut Prisma schema + pgvector + index'leri analiz et, optimal yapıyı öner. N+1 query risk'leri, index gap'leri, denormalize fırsatları, partitioning ihtiyacı, pgvector embedding boyutu ve HNSW parametreleri.

**Yetki:** READ-ONLY. Migration yazmaz, plan yazar.

**Skill:** `.claude/skills/conductor_db_architect/SKILL.md`

**Çağırdığı agent'lar:**
- `neryth_analyst` — schema + query patterns analizi
- `general-purpose` — pg performance research, pgvector best practices

**Çıktı:** `reports/conductor/db/YYYY-MM-DD_HH.md`
- Schema haritası (Mermaid ERD)
- Tablo başına satır sayısı tahmini (1 yıl, 5 yıl)
- Index analizi (kullanılan / kullanılmayan / eksik)
- Slow query candidates (kod taraması + EXPLAIN şablonu)
- Multi-tenant partition stratejisi (tenant_id partition key?)
- pgvector tuning (lists, ef_search, embedding boyut)
- Audit log büyüme planı (cold storage)
- 90-180-365 gün önerilen migration sırası

**Decision trigger:**
- Critical performance bottleneck → "migration sprint açalım mı?"

---

### T6. feature_scout (5 Agent + Anti-Bloat)

**Amaç:** 5 paralel agent UpKeep, MaintainX, Fiix, eMaint, Limble, Fracttal, IBM Maximo gibi CMMS rakiplerini ve genel SaaS dünyasını (Notion, Linear vs.) gezsin. Her agent farklı dimension araştırsın. Sonra 1 küratör hepsini sentezleyip **anti-bloat** filtresinden geçirsin.

**5 Scout Agent:**

| Scout | Odak | Kaynak |
|-------|------|--------|
| **CMMS_CORE** | UpKeep, MaintainX, Fiix, Limble feature roadmap | Their changelog, blog |
| **ENTERPRISE_OPS** | IBM Maximo, SAP PM, Infor EAM | Gartner reports, G2 |
| **MARITIME_NICHE** | ABS Wavesight, ShipManager NX, BASS | Maritime tech blogs |
| **GENERAL_SAAS** | Notion, Linear, Asana automations | Product Hunt, changelog |
| **SHIFT_TRACKING** | When I Work, Deputy, Connecteam, Shifts (MS Teams) | Bordro yazılım kıyas |

**Anti-Bloat Filtresi (küratör):**
Her önerilen feature için:
1. **Use case sayısı** — kaç farklı sektör (Neryth'in 11 sektöründen) bunu kullanır?
2. **Adoption tahmini** — kullanıcıların %X'i bunu kullanır mı?
3. **Effort:** S (1-3 gün), M (1-2 hafta), L (1+ ay)
4. **Mevcut feature'la örtüşme** — duplikasyon yaratıyor mu?
5. **Mobile-friendliness** — saha teknisyeni için işe yarar mı?

**KABUL ŞARTI:** Her feature en az 3 kriter geçmeli. Geçemeyen "icebox"a düşer.

**Vardiya Takibi (Shift Tracking) — SEED FEATURE:**
- İlk run'da küratöre **zorunlu olarak** "Vardiya takibi nasıl yapılmalı?" araştırması verilir
- Sonuçta `reports/conductor/feature/SHIFT_TRACKING_PLAN.md` üretilir
- İçerik: Modül adı önerisi, schema önerisi, RBAC, mobil UI, vardiya değişim akışı, Neryth'in mevcut Personnel + Maintenance modülleriyle entegrasyon noktaları

**Çıktı:** `reports/conductor/feature/YYYY-MM-DD_HH.md`
- "Önerilen" listesi (anti-bloat geçenler)
- "Icebox" listesi (geçemeyenler, neden reddedildi)
- Vardiya takibi detaylı plan (her run'da güncellenir)
- Roadmap önerisi (Now/Next/Later)

**Decision trigger:**
- Bir feature 3+ run üst üste önerilirse → "bunu roadmap'e alalım mı?"

---

## 5. Dashboard Artifact

**Lokasyon:** Cowork sidebar (kalıcı, sen sabah açarsın).

**Bölümler:**
1. **Üst banner:** Schedule durumu (Aktif / PAUSED) + son run zamanı + sonraki run
2. **6 track kartı** (3x2 grid):
   - Status renkleri: 🟢 ok / 🟡 ilgi / 🔴 karar/fail
   - Son delta + last run + next eligible
   - "Son raporu aç" linki (workspace path)
3. **Açık Kararlar tablosu:** Memory'deki `decision_pending_*` dosyalarının listesi + içerik özeti + "Onayla / Reddet" eylemleri (sen sabah burada karar verirsin, Conductor sonraki run'da buna göre davranır)
4. **Hata loğu:** Son 5 fail varsa stack/sebep
5. **Token/Maliyet izlemesi:** Run başına ~estimasyon + günlük toplam

**Veri kaynağı:** Direkt `workspace/.conductor/state.json` + `memory/decision_pending_*.md` (artifact içinden okuma yok — son run'da state'e gömülen veri statik).

---

## 6. İlk Run Sırası (Conductor'ın Bootstrap Çalıştırması)

İlk run özel — state hiç yok, 6 track da "eligible". Ama hepsini tek runda yapmak çok pahalı. Strateji:

| Run # | Saat | Çalışan track'ler | Gerekçe |
|-------|------|-------------------|---------|
| 1 (NOW) | 22:00 | T4 (file_tree, ONE-SHOT) + T5 (db_architect) | Statik analiz, hızlı, foundation lazım |
| 2 | 00:00 | T1 (test_optimizer) + T2 (sec_auditor) | Code-quality + security audit |
| 3 | 02:00 | T3 (ux_council, Pano sayfası) | UI council, web research ağırlıklı |
| 4 | 04:00 | T6 (feature_scout, **Vardiya seed**) | 5 agent + küratör |
| 5 | 06:00 | T1 (delta varsa) + T2 (delta varsa) | Refresh pass |
| 6 | 08:00 | Dashboard refresh + Kaan uyanmadan önce son hazırlık | Sen 08'de uyandığında her şey taze |

> Eğer karar birikirse run 3 veya 4'te auto-pause olabilir. O zaman 5-6 hiç çalışmaz, sen uyandığında dashboard'ta "PAUSED: 3 karar bekliyor" görürsün.

---

## 7. Sabah Kontrol Listesi (Senin İşin)

Sabah uyanıp Cowork'u açtığında:

1. **Dashboard artifact'ı aç** — üst banner kırmızı/yeşil mi?
2. **Açık Kararlar tablosu** — 0 ise her şey sorunsuz devam etmiş, 1+ ise her birine "approve / reject / ertele" diyeceksin
3. **Track raporlarına göz at** — özellikle:
   - `reports/conductor/filetree/REPORT.md` (one-shot, bir kez yapılacak)
   - `reports/conductor/feature/SHIFT_TRACKING_PLAN.md` (Vardiya takibi master plan)
   - `reports/conductor/sec/.../DECISION.md` (P0 sec finding varsa)
4. Bana mesaj at: "Conductor'ı durdur" / "T3'ü tekrar koştur" / "T6 raporunu uygula" gibi komutlarla devam ederiz

---

## 8. Konuşmamız Gereken 2 Son Karar

(Bunları sorduktan sonra build başlıyor.)

1. **UI Council yapısı:** 4 perspektif paralel mi çalışsın (hızlı + bağımsız argüman), yoksa round-robin sıralı mı (birbirini cevaplayarak — daha "tartışma" hissi ama 2-3x token)?
2. **Schedule başlangıç zamanı:** Şimdi mi başlasın (22:xx → bu gece 5-6 run), yoksa gece yarısı 00:00'da mı başlasın (4 run + sabah)?

---

## 9. Build Sırası (Onay Sonrası, Bu Conversation'da)

1. `.conductor/state.json` initial
2. `.claude/skills/conductor/SKILL.md` (master orchestrator)
3. 6 track skill dosyası
4. 6 command (.claude/commands/conductor-*.md)
5. Dashboard HTML template
6. Schedule task (cron */120 dk veya `0 */2 * * *`)
7. Memory entry'leri
8. Dry-run: Conductor'ı manuel tek çağrı, state.json düzgün oluştu mu doğrula
