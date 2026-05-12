---
description: Conductor Track 6 — Feature Scout (5 scout + küratör + anti-bloat). Vardiya Takibi her run'da iterate edilir.
---

# /conductor-feature

## Davranış

`.claude/skills/conductor_feature_scout/SKILL.md` skill'ini yükle ve çalıştır.

- **Force run:** true
- **Seed feature:** `shift-tracking-vardiya-takibi` (her run zorunlu)
- **Update state:** true

## Çıktı

- Bu run'da kabul edilen N feature
- Icebox'a düşen M feature
- Vardiya Takibi master plan V<X> güncellemesi (diff özet)
- Rapor linki: `reports/conductor/feature/<timestamp>/SUMMARY.md`
- Vardiya planı linki: `reports/conductor/feature/SHIFT_TRACKING_PLAN.md`
