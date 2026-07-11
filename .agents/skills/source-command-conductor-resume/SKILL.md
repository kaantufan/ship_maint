---
name: "source-command-conductor-resume"
description: "Auto-paused Conductor'ı resume eder. Önce pending decision'ları gözden geçir, hâlâ ≥3 ise resume etmez."
---

# source-command-conductor-resume

Use this skill when the user asks to run the migrated source command `conductor-resume`.

## Command Template

# /conductor-resume

## Davranış

1. `workspace/.conductor/state.json` oku
2. `schedule.paused == true` mı? Hayırsa: "Zaten aktif" mesajı, çık
3. `.conductor/pause` dosyası varsa: "Manuel pause aktif. Önce `.conductor/pause` dosyasını sil" mesajı, çık
4. `decisions_pending.length >= 3` ise: "X karar bekleniyor, resume etmek için en az kaçı resolve edilmeli" + listele, çık
5. Aksi halde:
   - `schedule.paused = false`
   - `schedule.pause_reason = null`
   - `schedule.next_run_at = now() + 5 dakika` (5dk sonra ilk run)
   - "Conductor resume edildi, sonraki run: <time>" mesajı

## Sonra

`/conductor-run` ile manuel ilk run'u tetikleyebilirsin.
