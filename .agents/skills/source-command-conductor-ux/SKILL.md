---
name: "source-command-conductor-ux"
description: "Conductor Track 3 — UX Council (4 paralel perspektif + Moderatör). Topic argümana göre belirlenir."
---

# source-command-conductor-ux

Use this skill when the user asks to run the migrated source command `conductor-ux`.

## Command Template

# /conductor-ux [topic]

## Davranış

Spawn the `conductor-ux-council` subagent using `.codex/agents/conductor-ux-council.toml` as its role contract. If subagents are unavailable, run the same read-only council locally.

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
