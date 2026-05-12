---
description: Conductor Track 3 — UX Council (4 paralel perspektif + Moderatör). Topic argümana göre belirlenir.
---

# /conductor-ux [topic]

## Davranış

`.claude/skills/conductor_ux_council/SKILL.md` skill'ini yükle ve çalıştır.

- **Topic:** argüman verilmişse o, verilmemişse state'in `topic_queue` head'i
- **Force run:** true (cadence dolmamış olsa bile)
- **Web research budget:** her perspektif için 3-5 fetch

## Çıktı

- `reports/conductor/ux/<topic>/DECISION.md` linki
- Çatışma matrisi (4 perspektif vs. konu boyutları)
- Final karar + uygulama planı özeti

## Örnek

```
/conductor-ux pano-dashboard-iterasyonu
/conductor-ux sidebar-information-architecture
/conductor-ux mobile-saha-teknisyeni-flow
```
