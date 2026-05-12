# File Tree Reorganization Report

**Conductor Run:** Bootstrap #1 (2026-05-12 ~22:30)
**Track:** T4 — file_tree_curator (ONE-SHOT)
**Yetki:** READ-ONLY — bu rapor hiçbir dosyayı taşımadı, sadece öneri yazıyor.

---

## TL;DR

- **İyi haber:** Workspace büyük ölçüde **zaten organize edilmiş**. `docs/archive/`, `docs/audits/`, `docs/plans/`, `docs/specs/`, `scripts/`, `stress-test/` mevcut. Önceki sprint'lerin çoğu doğru yerine taşınmış.
- **Düzensizlik:** Workspace root'ta hâlâ **11 son sprint dosyası** dağınık duruyor (NERYTH_V71_*, NERYTH_V72_*, NERYTH_STRESS_*, NERYTH_HEALTH_CHECK_7MAY, NERYTH_SENTRY_FIX_PLAN_7MAY, NERYTH_CONTINUE_PROMPT).
- **Önerilen aksiyon:** 11 dosyayı `docs/archive/v71-v72/` ve `docs/audits/` altına taşı. Risk: **sıfır** (bu dosyalar başka yerden import edilmiyor, sadece dokümantasyon).
- **Apply script:** `reports/conductor/filetree/apply.sh` üretildi (dry-run önce zorunlu).

---

## Mevcut Tree (workspace root özeti)

```
gemi_maintaince/
├── backend/                      (kod — DOKUNMA)
├── frontend/                     (kod — DOKUNMA)
├── shared/                       (kod — DOKUNMA)
├── infra/, docker-compose*.yml, Caddyfile, Dockerfile  (infra — DOKUNMA)
├── docs/
│   ├── active/                   ✓ var
│   ├── archive/                  ✓ var (10 NERYTH_*.md zaten taşınmış)
│   ├── audits/                   ✓ var (4 audit raporu)
│   ├── plans/                    ✓ var (5 plan/MULTI_SECTOR_PLAN_V6)
│   └── specs/                    ✓ var (NERYTH_IMPLEMENTATION_PLAN.md)
├── reports/
│   └── conductor/                ✓ yeni (Conductor output)
│       ├── filetree/REPORT.md
│       └── db/<timestamp>.md
├── scripts/                      ✓ var (deploy.sh, backup.sh, monitor.sh, restore.sh, verify-phase2.sh)
├── stress-test/                  ✓ var
├── .conductor/                   ✓ yeni (state.json)
├── .claude/                      ✓ var (skills + commands)
├── CLAUDE.md                     (kök — dokunma)
├── CONDUCTOR_PLAN.md             (kök — kalsın, master plan)
├── README.md                     (kök — dokunma)
├── package.json                  (kök — dokunma)
│
├── NERYTH_V71_AUDIT_REPORT.md          ⬅ dağınık
├── NERYTH_V71_IMPLEMENTATION_PLAN.md   ⬅ dağınık
├── NERYTH_V71_README.md                ⬅ dağınık
├── NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md ⬅ dağınık
├── NERYTH_V71_SMOKE_REPORT.md          ⬅ dağınık
├── NERYTH_V71_TEST_PLAN.md             ⬅ dağınık
├── NERYTH_V72_SPRINT_SUMMARY.md        ⬅ dağınık
├── NERYTH_STRESS_TEST_PLAN.md          ⬅ dağınık
├── NERYTH_STRESS_TEST_RESULTS.md       ⬅ dağınık
├── NERYTH_HEALTH_CHECK_7MAY.md         ⬅ dağınık
├── NERYTH_SENTRY_FIX_PLAN_7MAY.md      ⬅ dağınık
├── NERYTH_CONTINUE_PROMPT.md           ⬅ dağınık (kişisel prompt notu)
└── start-dev.sh                       (kök script — kalsın)
```

---

## Önerilen Tree (apply sonrası)

```
gemi_maintaince/
├── (... kod & infra aynen ...)
├── docs/
│   ├── active/
│   ├── archive/
│   │   ├── (mevcut 10 dosya korunur)
│   │   ├── v71/                  ⬅ YENİ klasör
│   │   │   ├── NERYTH_V71_AUDIT_REPORT.md
│   │   │   ├── NERYTH_V71_IMPLEMENTATION_PLAN.md
│   │   │   ├── NERYTH_V71_README.md
│   │   │   ├── NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md
│   │   │   ├── NERYTH_V71_SMOKE_REPORT.md
│   │   │   └── NERYTH_V71_TEST_PLAN.md
│   │   ├── v72/
│   │   │   └── NERYTH_V72_SPRINT_SUMMARY.md
│   │   └── prompts/
│   │       └── NERYTH_CONTINUE_PROMPT.md
│   ├── audits/
│   │   └── (mevcut + ↓ taşınanlar)
│   │       ├── NERYTH_HEALTH_CHECK_7MAY.md
│   │       ├── NERYTH_STRESS_TEST_PLAN.md
│   │       └── NERYTH_STRESS_TEST_RESULTS.md
│   ├── plans/
│   │   └── (mevcut + ↓ taşınan)
│   │       └── NERYTH_SENTRY_FIX_PLAN_7MAY.md
│   └── specs/                       ✓ değişmedi
├── (... aynen ...)
```

---

## Move Matrix

| Mevcut Path | Önerilen Path | Kategori | Risk | İşlem |
|-------------|---------------|----------|------|-------|
| `NERYTH_V71_AUDIT_REPORT.md` | `docs/archive/v71/` | ARCHIVE_PLAN | 🟢 sıfır | git mv |
| `NERYTH_V71_IMPLEMENTATION_PLAN.md` | `docs/archive/v71/` | ARCHIVE_PLAN | 🟢 sıfır | git mv |
| `NERYTH_V71_README.md` | `docs/archive/v71/` | ARCHIVE_DOC | 🟢 sıfır | git mv |
| `NERYTH_V71_SECTOR_TERMINOLOGY_MATRIX.md` | `docs/archive/v71/` | ARCHIVE_REF | 🟢 sıfır | git mv |
| `NERYTH_V71_SMOKE_REPORT.md` | `docs/archive/v71/` | ARCHIVE_TEST | 🟢 sıfır | git mv |
| `NERYTH_V71_TEST_PLAN.md` | `docs/archive/v71/` | ARCHIVE_PLAN | 🟢 sıfır | git mv |
| `NERYTH_V72_SPRINT_SUMMARY.md` | `docs/archive/v72/` | ARCHIVE_PLAN | 🟢 sıfır | git mv |
| `NERYTH_STRESS_TEST_PLAN.md` | `docs/audits/` | AUDIT | 🟢 sıfır | git mv |
| `NERYTH_STRESS_TEST_RESULTS.md` | `docs/audits/` | AUDIT | 🟢 sıfır | git mv |
| `NERYTH_HEALTH_CHECK_7MAY.md` | `docs/audits/` | AUDIT | 🟢 sıfır | git mv |
| `NERYTH_SENTRY_FIX_PLAN_7MAY.md` | `docs/plans/` | FIX_PLAN | 🟢 sıfır | git mv |
| `NERYTH_CONTINUE_PROMPT.md` | `docs/archive/prompts/` | PROMPT_NOTE | 🟢 sıfır | git mv |

**Toplam:** 12 dosya, 0 risk.

---

## Risk Analizi

- Bu dosyaların hiçbiri `import` edilmiyor (sadece markdown dokümantasyon)
- CI scripts (`package.json`, GitHub Actions) içinde path referansı **yok**
- CLAUDE.md içinde sadece `MULTI_SECTOR_PLAN_V6.html` ve `MULTI_SECTOR_PLAN_V5.html` referansı geçiyor — bunlar zaten `docs/plans/` ve `docs/archive/` içinde
- Dockerfile/COPY referansı **yok** (sadece backend/frontend `src` kopyalanır)
- README.md içinde bu dosyalara referans **yok**

---

## NOT-Touched (dokunma listesi)

Aşağıdaki dosyalar kökte kalmalı (kritik veya stabil):
- `CLAUDE.md` — proje konfigürasyonu
- `CONDUCTOR_PLAN.md` — master plan (Kaan açıkça istedi)
- `README.md` — proje ana sayfası
- `package.json`, `package-lock.json`
- `docker-compose.yml`, `docker-compose.prod.yml`, `Dockerfile`, `Caddyfile`
- `.env`, `.env.example`, `.gitignore`, `.gitattributes`
- `start-dev.sh` — dev script (çok kullanılıyor)
- `MEMORY.md` referansları (yok, ama yine de kontrol edildi)

---

## Apply Script

`reports/conductor/filetree/apply.sh` üretildi.

**Kullanım:**
```bash
# Önce dry-run (zorunlu, ne yapacağını gösterir)
bash reports/conductor/filetree/apply.sh --dry-run

# Onayladıysan, gerçek run:
bash reports/conductor/filetree/apply.sh

# Sonra:
git add -A
git commit -m "chore: archive v71-v72 sprint docs to docs/"
```

---

## Açık Karar (Conductor decisions_pending'e eklendi)

**Topic:** `file-tree-apply`
**Severity:** P2 (low risk, cosmetic)
**Soru:** Önerilen 12-dosya reorganization'ı uygulayalım mı?

Seçenekler:
1. **Tam apply** — `bash reports/conductor/filetree/apply.sh` çalıştır
2. **Sadece V71 paketi** — Sadece 6 V71 dosyasını taşı, geri kalanı sonra
3. **Reddet** — Root'ta kalsın
4. **Reddet + tekrar koşma** — Bu raporu sil, `state.tracks.file_tree_curator.completed = true` kalsın

**Conductor'ın tavsiyesi:** Tam apply. Risk gerçekten sıfır, root temizliği gelecek 6-12 ay daha kolay navigasyon sağlar.

---

## Track Tamamlandı

`state.tracks.file_tree_curator.completed = true` ayarlanacak. Bu track bir daha çağrılmayacak. Sadece `/conductor-filetree` ile manuel re-run mümkün (eğer `completed` flag'i resetlersen).

## Sonraki Run İçin Not

Yok. One-shot.
