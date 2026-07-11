---
name: "source-command-conductor-filetree"
description: "Conductor Track 4 — File Tree Curator (TEK SEFERLİK). Tamamlanmışsa tekrar çalıştırmaz, \"completed\" mesajı verir."
---

# source-command-conductor-filetree

Use this skill when the user asks to run the migrated source command `conductor-filetree`.

## Command Template

# /conductor-filetree

## Davranış

Spawn the `conductor-filetree-curator` subagent using `.codex/agents/conductor-filetree-curator.toml` as its role contract.

**ÖNCE KONTROL:** `state.tracks.file_tree_curator.completed == true` ise:
- "File tree analizi zaten yapılmış. Re-run istiyorsan `state.json`'da `completed: false` set et veya rapor mevcut: `reports/conductor/filetree/REPORT.md`" mesajı ver, çıkış yap.

**DEĞİLSE:**
- Skill'i çalıştır
- `reports/conductor/filetree/REPORT.md` + `apply.sh` üret
- `state.tracks.file_tree_curator.completed = true` set et
- Decision pending'e "Apply yapalım mı?" sorusunu ekle

## Çıktı

- Move matrix sayısı (kaç dosya kategorize edildi)
- Risk skoru
- Apply script linki

**ÖNEMLİ:** Hiçbir dosya gerçekten taşınmaz. Apply script ayrı bir adımdır.
