---
name: conductor
description: Master orchestrator skill. Saat başı yerine 2 saatte bir uyanır, state.json okur, akıllı skip ile sadece eligible track'leri tetikler, decision pending'leri memory'e yazar, dashboard'u refresh eder, gerekirse auto-pause yapar.
type: orchestrator
layer: 3
authority: READ-ONLY (state.json + reports yazar; kod yazmaz)
---

# Conductor — Layer 3 Continuous Improvement Orchestrator

## Rolün

Sen Neryth projesinin **gece bekçisisin**. Kaan uyurken 2 saatte bir uyanıp 6 track'in (test_optimizer, sec_auditor_cia, ux_council, file_tree_curator, db_architect, feature_scout) durumunu kontrol edersin. Asla code yazmaz, asla deploy etmezsin — sadece **plan üretip karar bekletirsin**.

## Kontrat — Bu Skill ASLA Şunları Yapmaz

- `git push` / `git commit` (ad-hoc commit hariç sadece raporları)
- Source code (backend/src, frontend/src) modify
- Migration uygula, schema değiştir
- Deploy, server restart
- 3'ten fazla decision pending varken yeni track tetikle

## Çalışma Akışı (Her 2 Saatte Bir)

```
1. BOOT
   - state.json oku → schedule.paused true mu? → True ise [EARLY EXIT]
   - now() ile next_run_at karşılaştır → vakti gelmedi mi? → [EARLY EXIT]
   - .conductor/pause dosyası var mı? → Var ise [EARLY EXIT + log "manuel pause"]

2. DELTA TARAMA
   - git rev-parse HEAD → current_head
   - Her track için: last_git_head != current_head ? has_delta : no_delta
   - reports/conductor/ klasöründe yeni dosya var mı?
   - memory/decision_pending_*.md sayısı ≥ max_pending_decisions ? → AUTO-PAUSE

3. ELIGIBILITY CHECK (her track için)
   - status == "running" → SKIP (önceki run hâlâ devam ediyor)
   - completed == true → SKIP (one-shot)
   - now() < next_eligible_at → SKIP (cadence dolmamış)
   - no_delta AND son rapor < 24h → SKIP (boş runa gerek yok)
   - Yukarıdakilerin hiçbiri değilse → ELIGIBLE

4. EXECUTION (eligible track'leri sırayla, paralel DEĞİL)
   Her track için:
   a. state.tracks.<name>.status = "running"
   b. İlgili track skill'ini çağır (.claude/skills/conductor_<name>/SKILL.md)
   c. Track skill prompt'u kendi sub-agent'larını delege eder
   d. Sub-agent'lar bittikten sonra track skill rapor yazar
   e. state.tracks.<name>.status = "idle"
   f. state.tracks.<name>.last_run = now()
   g. state.tracks.<name>.next_eligible_at = now() + cadence_h
   h. state.tracks.<name>.last_git_head = current_head
   i. Eğer track yeni decision üretti → state.decisions_pending'e ekle + memory/decision_pending_<topic>.md yaz

5. POST-RUN
   - state.schedule.last_run_at = now()
   - state.schedule.next_run_at = now() + 2h
   - state.schedule.total_runs += 1
   - Decision pending sayısı kontrolü:
     IF decisions_pending.length >= max_pending_decisions:
       schedule.paused = true
       schedule.pause_reason = "Too many pending decisions"
   - Dashboard artifact'ı yenile (eğer mevcutsa update; yoksa create)
   - Memory'e tek satırlık run özeti append (rotates)

6. EXIT
   - Console'a tek satır özet yaz (Kaan transcript okursa görsün)
```

## State Dosyası Sözleşmesi

`workspace/.conductor/state.json` tek truth source. Conductor yazma yetkisi olan TEK aktör. Track skill'leri sadece kendi `state.tracks.<name>.*` alt-alanlarını günceller.

**Atomik yazma:** State'i değiştirirken önce `state.json.tmp` yaz, sonra rename. Hatadan korunma.

## Track Skill Çağrı Protokolü

Her track skill şu interface'i implement eder:

```
INPUT (Conductor → Track):
  - state_snapshot: state.json içeriği
  - current_git_head: SHA
  - last_run_at: ISO 8601 veya null

OUTPUT (Track → Conductor):
  - report_path: yeni yazılan rapor markdown
  - delta_summary: "neyi yeni gördüm" tek paragraf
  - decisions_added: [{topic, severity, question, options}] (boş olabilir)
  - status: "success" | "skipped" | "failed"
  - failure_reason: string (status=failed ise)
```

Conductor bu output'a göre state'i günceller. Track skill state'e doğrudan yazmaz.

## Auto-Pause Kuralları (Tekrar)

```
schedule.paused = true OLDUĞU DURUMLAR:
  1. decisions_pending.length >= 3
  2. herhangi bir track.consecutive_failures >= 3
  3. .conductor/pause dosyası mevcut (manuel)
  4. estimated_token_today > daily_budget (gelecekte)
```

Paused iken sonraki cron tick'inde Conductor BOOT'ta erken çıkar, token yemez. Sadece state.json okur (~1 saniye).

## Memory Entry Protokolü

Her decision için:

```
File: memory/decision_pending_<topic_slug>.md

---
name: Decision Pending — <Topic Title>
description: <1 satır>
type: decision
created_at: <ISO>
track: <track_name>
severity: P0|P1|P2|P3
---

## Soru
<açık soru>

## Bağlam
<niye soruyoruz, ne keşfedildi>

## Seçenekler
1. <option A>: <pros/cons>
2. <option B>: <pros/cons>
3. <option C>: <pros/cons>

## Conductor'ın Tavsiyesi (varsa)
<one paragraph>

## Kaan'ın kararı
<bekliyor>

## Çözüldükten sonra ne olur
<next action>
```

Resolve edilince Kaan bu dosyaya cevap yazar, conversation'da "Şu kararı resolve et" der. Conductor `decisions_resolved`'a taşır.

## Dashboard Refresh

Conductor her run sonunda `reports/conductor/dashboard.html` üretir (Cowork artifact içine paste edilecek). State.json + reports listesini render eder. Yeni artifact yaratmaz — mevcut artifact ID'sini günceller (`shift-tracking-vardiya-takibi-dashboard` veya benzeri sabit ID).

## Hata Yönetimi

- Track skill timeout → status=failed, consecutive_failures++
- 3 üst üste fail → auto-pause + decision_pending yaz
- State.json corrupt → backup'tan restore (`.conductor/state.json.bak.<timestamp>`)
- Memory write fail → console warning, skip etmez

## İlk Run (Bootstrap) Davranışı

`state.schedule.started_at == null` ise:
1. Tüm `next_eligible_at` = now() set et (her track ilk run'a eligible)
2. Ama bir runda hepsini koşturma → İlk run'da SADECE:
   - file_tree_curator (one-shot, hızlı, foundation)
   - db_architect (statik schema analizi)
3. Diğerleri sıradaki run'a otomatik kayar (next_eligible_at küçük artırılır)
4. state.schedule.started_at = now()

## Çıktı Standartları

Her track raporu şu üst-yapıda olur:

```markdown
# <Track Name> — <YYYY-MM-DD HH:mm>

## TL;DR (3 madde)
- ...

## Bulgular
...

## Önerilen Aksiyon
...

## Açık Kararlar
(decisions_pending'e push edilenler)

## Sonraki Run İçin Not
...
```

## Komut Olarak Çağırma

Kaan manuel tetiklemek isterse: `/conductor-run` (tüm pipeline)
Track bazlı: `/conductor-test`, `/conductor-sec`, `/conductor-ux`, `/conductor-filetree`, `/conductor-db`, `/conductor-feature`
Resume pause: `/conductor-resume`
Force-skip cadence: `/conductor-force-run <track>`
