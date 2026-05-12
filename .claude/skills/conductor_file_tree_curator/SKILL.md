---
name: conductor_file_tree_curator
description: TEK SEFERLİK. Workspace root'taki dağınık dosyaları sınıflandırır, önerilen tree'yi rapor olarak yazar. Dosya TAŞIMAZ. Tamamlanınca state.completed=true ile bir daha çalışmaz.
type: track
parent: conductor
authority: READ-ONLY
one_shot: true
---

# Track 4 — File Tree Curator (TEK SEFERLİK)

## Önemli

Bu track **tek seferlik**. Tamamlandıktan sonra `state.tracks.file_tree_curator.completed = true` → bir daha çağrılmaz.

**Hiçbir dosya taşımaz, silmez, rename etmez.** Sadece rapor + öneri + onay-sonrası uygulama scripti üretir.

## Tetiklendiğin Anda

Conductor sana state'i verir. İlk run (ve büyük ihtimal tek run).

## Yapacakların

### Adım 1: Tam Dosya Envanteri
- `git ls-files` → versionlanmış dosyalar
- Workspace root'ta `*.md`, `*.html`, `*.json`, `*.bak`, `*.sh` topla
- Her birinin son commit tarihi (`git log -1 --format=%ai -- <file>`)
- Boyut (yaklaşık satır sayısı)

### Adım 2: Kategorize Et

Her dosyaya bir kategori ver (heuristic):

| Kategori | Pattern | Hedef Klasör |
|----------|---------|--------------|
| ACTIVE_DOC | CLAUDE.md, README.md, package.json | (kök, dokunma) |
| ACTIVE_PLAN | CONDUCTOR_PLAN.md, MULTI_SECTOR_PLAN_V6.html | `docs/active/` |
| ARCHIVE_PLAN | MULTI_SECTOR_PLAN_V5.html, NERYTH_SPRINT_*_COMPLETE.md | `docs/archive/sprints/` |
| AUDIT_REPORT | NERYTH_*_AUDIT*.md, NERYTH_SECURITY_*.md | `reports/audits/` |
| TEST_REPORT | NERYTH_TEST_*.md, NERYTH_E2E_*.md | `reports/tests/` |
| FIX_PLAN | NERYTH_FIX_*.md | `reports/fixes/` |
| UX_AUDIT | NERYTH_UX_*.md, NERYTH_COMPETITIVE_DESIGN_*.md | `reports/ux/` |
| FEATURE_PLAN | NERYTH_FUNCTIONAL_*.md, NERYTH_SYSTEM_KB_*.md | `docs/features/` |
| LANDING_ARCHIVE | landing-v*.html, landing-*-backup.html | `legacy/landing/` |
| BAK_FILE | *.bak, *.bak2, *.old | `legacy/bak/` (veya silme önerisi) |
| INFRA | docker-compose*.yml, Caddyfile, Dockerfile | (kök, ASLA dokunma) |
| ENV | .env, .env.example | (kök, ASLA dokunma) |
| GIT_META | .gitignore, .gitattributes | (kök) |
| SCRIPT | *.sh | `scripts/` veya kökte bırak (mantığına göre) |
| UNCERTAIN | yukarıdaki kategorilere uymayan | `(uncertain - need Kaan input)` |

### Adım 3: Risk Analizi

Her taşıma için kontrol:
- Bu dosyaya `import` edilen başka dosyalar var mı? (`git grep "<filename>"`)
- README.md veya CLAUDE.md içinde path ile referans veriliyor mu?
- CI script'lerde (`package.json scripts`, GitHub Actions yml) path ile referans var mı?
- Dockerfile'da COPY <file> var mı?

Risk varsa: NOT taşı, `uncertain` listesine al.

### Adım 4: Önerilen Yeni Tree

`tree -L 3` benzeri çıktı (ASCII):

```
gemi_maintaince/
├── backend/                     (dokunma)
├── frontend/                    (dokunma)
├── shared/                      (dokunma)
├── docs/
│   ├── active/
│   │   ├── CONDUCTOR_PLAN.md
│   │   └── MULTI_SECTOR_PLAN_V6.html
│   ├── features/
│   │   └── NERYTH_SYSTEM_KB_PLAN.md
│   └── archive/
│       └── sprints/
│           ├── NERYTH_SPRINT_A_COMPLETE.md
│           └── ...
├── reports/
│   ├── audits/
│   ├── tests/
│   ├── fixes/
│   ├── ux/
│   └── conductor/                (Conductor'ın output'u)
├── legacy/
│   ├── landing/
│   └── bak/
├── scripts/
├── .conductor/
├── .claude/
├── CLAUDE.md
├── README.md
└── package.json
```

### Adım 5: Move Matrix

```markdown
| Mevcut Path | Önerilen Path | Kategori | Risk | İşlem |
|-------------|---------------|----------|------|-------|
| NERYTH_SPRINT_A_COMPLETE.md | docs/archive/sprints/ | ARCHIVE_PLAN | düşük | mv |
| MULTI_SECTOR_PLAN_V5.html | docs/archive/ | ARCHIVE_PLAN | düşük | mv |
| index.html.bak | legacy/bak/ veya delete | BAK_FILE | sıfır | mv |
| ... | ... | ... | ... | ... |
```

### Adım 6: Apply Script (manuel, onaylanırsa)

`reports/conductor/filetree/apply.sh`:

```bash
#!/usr/bin/env bash
# File tree reorganization apply script
# Generated: <timestamp>
# Run only after Kaan approval. Use --dry-run first.

set -euo pipefail

DRY_RUN="${1:-}"

run() {
  if [[ "$DRY_RUN" == "--dry-run" ]]; then
    echo "[DRY] $*"
  else
    echo "[RUN] $*"
    eval "$*"
  fi
}

# Klasörleri oluştur
run "mkdir -p docs/active docs/archive/sprints docs/features"
run "mkdir -p reports/audits reports/tests reports/fixes reports/ux"
run "mkdir -p legacy/landing legacy/bak scripts"

# Taşımalar
run "git mv NERYTH_SPRINT_A_COMPLETE.md docs/archive/sprints/"
# ... (her satır git mv ile, paths absolute relative to repo root)

# Onay sonrası commit
echo "Done. Now: git add -A && git commit -m 'chore: file tree reorganization'"
```

### Adım 7: Tamamlama
- Rapor yaz: `reports/conductor/filetree/REPORT.md`
- Apply script yaz: `reports/conductor/filetree/apply.sh`
- Conductor'a output:
  ```json
  {
    "report_path": "reports/conductor/filetree/REPORT.md",
    "delta_summary": "File tree analizi tamamlandı. N dosya kategorize, M taşıma önerildi, K uncertain.",
    "decisions_added": [
      {
        "topic": "file-tree-apply",
        "severity": "P1",
        "question": "Önerilen file tree reorganization'ı uygulayalım mı?",
        "options": [
          "Tam apply (apply.sh çalıştır)",
          "Sadece düşük-risk taşımaları yap",
          "Sadece archive klasörü oluştur, ben elle taşırım",
          "Şimdilik reddet"
        ]
      }
    ]
  }
  ```
- State'te `completed = true` set et (Conductor yapacak, ama sen output'unda söyleyeceksin)

## Çıktı Şablonu

`reports/conductor/filetree/REPORT.md`:

```markdown
# File Tree Reorganization Report — <timestamp>

## TL;DR
- N dosya tarandı
- M kategorize, K uncertain
- L taşıma önerildi
- Sıfır kayıp risk (her path için referans kontrolü yapıldı)

## Mevcut Tree (özet)
```
<tree çıktısı>
```

## Önerilen Tree
```
<tree çıktısı>
```

## Kategori Dağılımı
| Kategori | Sayı | Toplam Boyut |
|----------|------|--------------|
| ACTIVE_PLAN | 3 | 120KB |
| ARCHIVE_PLAN | 22 | 850KB |
...

## Move Matrix
(yukarıdaki tablo)

## Uncertain (Kaan kararı lazım)
| Dosya | Niye uncertain | Sorum |
|-------|----------------|-------|
| ... | ... | ... |

## Risk Listesi
- Yok / 0 risk (her path için cross-reference kontrol yapıldı)

## Apply Script
`reports/conductor/filetree/apply.sh` üretildi.
Çalıştırma: `bash reports/conductor/filetree/apply.sh --dry-run` (önce dry-run)

## Açık Karar
Bu raporu uygulayalım mı? → decisions_pending'e eklendi
```

## Yapma

- Hiçbir dosyayı taşıma, sil, rename etme
- `backend/`, `frontend/`, `shared/`, `infra/`, `.git/`, `node_modules/` içine girme
- `.env`, `Dockerfile`, `Caddyfile`, `docker-compose*.yml` ile ilgili öneri yapma (sabit, dokunma)
- Tek run'da iş bitir, kalmasın
