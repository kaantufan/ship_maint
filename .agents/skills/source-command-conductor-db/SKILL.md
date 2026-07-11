---
name: "source-command-conductor-db"
description: "Conductor Track 5 — Database Architect. Schema + index + partition + pgvector analiz."
---

# source-command-conductor-db

Use this skill when the user asks to run the migrated source command `conductor-db`.

## Command Template

# /conductor-db

## Davranış

Spawn the `conductor-db-architect` subagent using `.codex/agents/conductor-db-architect.toml` as its role contract. If subagents are unavailable, run the same read-only audit locally.

- **Force run:** true
- **Update state:** true

## Çıktı

- Mermaid ERD diagramı
- 90 gün / 180 gün / 365 gün migration roadmap (TL;DR)
- En kritik 3 risk
- Rapor linki: `reports/conductor/db/<timestamp>.md`
