---
name: "source-command-conductor-sec"
description: "Conductor Track 2 — CIA-level Security Auditor'ı tek başına çalıştır."
---

# source-command-conductor-sec

Use this skill when the user asks to run the migrated source command `conductor-sec`.

## Command Template

# /conductor-sec

## Davranış

`.Codex/skills/conductor_sec_auditor_cia/SKILL.md` skill'ini yükle ve çalıştır.

- **Force run:** true
- **Update state:** true

## Çıktı

`reports/conductor/sec/<timestamp>.md` raporunun TL;DR + CIA matrisini chat'e yapıştır + dosya linki.

**Eğer yeni P0 bulgu varsa**, chat'in başında 🚨 ile öne çıkar.
