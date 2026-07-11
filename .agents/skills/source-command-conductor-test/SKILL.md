---
name: "source-command-conductor-test"
description: "Conductor Track 1 — Test Optimizer'ı tek başına çalıştır. Cadence kontrolünü atlar (force)."
---

# source-command-conductor-test

Use this skill when the user asks to run the migrated source command `conductor-test`.

## Command Template

# /conductor-test

## Davranış

`.Codex/skills/conductor_test_optimizer/SKILL.md` skill'ini yükle ve çalıştır.

- **Force run:** true (cadence dolmamış olsa bile çalıştır)
- **Update state:** true (last_run_at + next_eligible_at güncelle)

## Çıktı

`reports/conductor/test/<timestamp>.md` raporunun ilk 30 satırını chat'e yapıştır + dosya linki.
