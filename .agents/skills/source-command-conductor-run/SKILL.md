---
name: "source-command-conductor-run"
description: "Tüm Conductor pipeline'ını manuel çalıştırır. State.json okur, eligible track'leri sırayla koşturur, dashboard'u günceller."
---

# source-command-conductor-run

Use this skill when the user asks to run the migrated source command `conductor-run`.

## Command Template

# /conductor-run

## Davranış

Spawn the `conductor` subagent using `.codex/agents/conductor.toml` as its role contract with this input:

- **Mode:** manual
- **State path:** `workspace/.conductor/state.json`
- **Force ignore cadence:** false (cadence kontrolüne uy)
- **Verbose:** true (her adımı raporla)

## Beklenen Çıktı

1. Conductor BOOT log (paused mı, kaç track eligible)
2. Her eligible track için skill çağrısı + sonuç
3. State.json güncellenmiş hali
4. Dashboard refresh
5. Decision pending varsa memory'e yazılmış memory dosya listesi
6. Tek satır özet: "Run #N tamamlandı. X track çalıştı, Y decision eklendi, schedule durumu: ACTIVE/PAUSED"

## Hata Durumları

- State.json okunamıyor → backup'tan restore (`.conductor/state.json.bak.*`)
- Track skill yok → hata logla, skip et
- Auto-pause tetiklendi → sonraki run skip edilecek, kullanıcıya açıklama
