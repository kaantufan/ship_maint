---
name: "source-command-conductor-sec"
description: "Conductor Track 2 — CIA-level Security Auditor'ı tek başına çalıştır."
---

# source-command-conductor-sec

Use this skill when the user asks to run the migrated source command `conductor-sec`.

## Command Template

# /conductor-sec

## Davranış

Spawn the `conductor-sec-auditor` subagent using `.codex/agents/conductor-sec-auditor.toml` as its role contract. If subagents are unavailable, run the same read-only CIA audit locally.

- **Force run:** true
- **Update state:** true

## Çıktı

`reports/conductor/sec/<timestamp>.md` raporunun TL;DR + CIA matrisini chat'e yapıştır + dosya linki.

**Eğer yeni P0 bulgu varsa**, chat'in başında 🚨 ile öne çıkar.
