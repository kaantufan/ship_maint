---
name: "source-command-conductor-status"
description: "Conductor mevcut durumunu insan-okunabilir özet halinde yaz."
---

# source-command-conductor-status

Use this skill when the user asks to run the migrated source command `conductor-status`.

## Command Template

# /conductor-status

## Davranış

1. `workspace/.conductor/state.json` oku
2. Şu özeti yaz:

```
🎼 Neryth Conductor — Durum

Schedule: <ACTIVE/PAUSED>
Last run: <X saat önce>
Next run: <Y saat sonra>
Total runs: N

Tracks:
  T1. test_optimizer    [🟢 idle]  son: 4h önce  → eligible 2h sonra
  T2. sec_auditor_cia   [🟢 idle]  son: 6h önce  → eligible 2h sonra
  T3. ux_council        [🟡 backlog] son: 10h önce → topic: <topic>
  T4. file_tree_curator [✅ done]  → reports/conductor/filetree/REPORT.md
  T5. db_architect      [🟢 idle]  son: 11h önce → eligible 1h sonra
  T6. feature_scout     [🟢 idle]  son: 10h önce → eligible 2h sonra

Açık Kararlar (N):
  1. <topic>: <kısa soru> — memory/decision_pending_<topic>.md
  2. ...

Son raporlar:
  - reports/conductor/test/...
  - reports/conductor/sec/...
```

3. Eğer auto-pause sebebi varsa kırmızı ile öne çıkar.
