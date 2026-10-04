# 🚀 START HERE — Neryth V7.1 Claude Code Setup

> **Buradasın çünkü Claude Code Desktop App üzerinden Neryth'i sürmek istiyorsun.** Aşağıdaki adımları sırayla yap — toplam ~5 dakika.

---

## ⚡ Hızlı Kurulum (3 Adım)

### 1️⃣ Setup wizard'ı çalıştır

Mac terminal'ini aç (Spotlight: `terminal`), şunu yapıştır ve Enter:

```bash
cd ~/Desktop/neryth && ./scripts/setup-claude-code.sh
```

Wizard senden şunları soracak (input'lar gizli):
- SSH host (kiralık sunucunun IP'si veya hostname'i)
- SSH user (default: `root`)
- Postgres user (default: `neryth_user`)
- **Postgres parolası**
- Postgres veritabanı adı (default: `neryth`)
- **OpenAI API key** (`sk-proj-...`) — yoksa: https://platform.openai.com/api-keys
- **GitHub PAT** (`ghp_...`, sadece read scope) — yoksa: https://github.com/settings/tokens

Wizard otomatik olarak:
- Eksik brew paketlerini kurar (`jq`, `autossh`, `postgresql@16`)
- `.env.claude` dosyasını oluşturur (0600 izniyle, gitignore'da)
- SSH tunnel'ı arka planda açar
- DB'ye ping atar (+ pgvector kontrolü)
- OpenAI API key'in geçerli olduğunu doğrular

Hata olursa wizard nerede takıldığını söyler — sorunu çöz, tekrar çalıştır. Script idempotent — yeniden çalışsa zarar vermez.

### 2️⃣ Claude Desktop App'ı restart et

Wizard "Setup complete" dedikten sonra:
- Claude Desktop App'i tam kapat (Cmd+Q)
- Tekrar aç

İlk açılışta Claude şunları soracak:
- `postgres` MCP'ye izin → **Allow**
- `github` MCP'ye izin → **Allow**
- `filesystem` MCP'ye izin → **Allow**
- `chrome-devtools` MCP'ye izin → **Allow**

### 3️⃣ Hazır mı diye kontrol et

Yeni bir sohbet aç ve şunu yaz:

```
/v7-status
```

Beklenen çıktı:
```
📍 Branch: v7.1 @ <sha> ...
🎼 Conductor: paused=false, next_run=..., pending=0
🔌 DB tunnel: OPEN
```

Tunnel OPEN ve Conductor RUNNING görüyorsan — **hazırsın**.

---

## 🎯 İlk Gerçek Kullanım

### Subagent'lar ile çalış

Direkt mention'la tetikleyebilirsin:

```
@neryth-analyst V7.1'de hangi route'larda raw Prisma kullanılıyor? Listele.
```

```
@neryth-pm Phase 4 başlat — Checklist Builder v2 spec'i hazırla, fixer'a delege et.
```

```
@neryth-cybersec OWASP LLM audit yap — son 3 commit'i tara.
```

```
@neryth-ai gpt-4o-mini rate limit'i 5/min korumalı mı kontrol et.
```

### Slash komutlar

| Komut | Ne yapar |
|-------|----------|
| `/v7-status` | Branch + Conductor + tunnel + decisions snapshot |
| `/v7-quality-gate` | `fixer-control` subagent'ı ile 14-step gate çalıştır |
| `/v7-conductor-run` | Conductor'ı manuel tetikle (normalde 2h'da bir) |

### Conductor (otonom)

- Her **2 saatte bir** otomatik çalışır
- 6 track (test/security/UX/DB/feature/filetree) durumlarına göre eligible olanı çalıştırır
- Kararlar çıkarsa `memory/decision_pending_*.md` dosyaları olarak yazar
- "Neryth Conductor Dashboard" artifact'ında durumu görürsün

⚠️ **Önemli**: Scheduled task Claude Desktop App **AÇIKKEN** çalışır. Kapalıyken kaçırılan run, uygulamayı açtığında yakalanır.

---

## 🛡️ Güvenlik

### Hemen yapman gereken

**1. Eski Supabase parolasını rotate et.**
Git history'deki eski `settings.local.json` commit'lerinde Supabase parolası (`<SET_A_UNIQUE_PASSWORD; HISTORICAL_SEED_PASSWORD_RETIRED>`) gözüküyor. Supabase'i kullanmıyorsan bile, leak olduğunu bilmen lazım:

```bash
# Eğer Supabase hesabı aktif ise: parolasını panel'den değiştir
# Eğer git history'yi de temizlemek istersen (büyük iş):
brew install bfg
bfg --replace-text passwords.txt --no-blob-protection .
git reflog expire --expire=now --all && git gc --prune=now --aggressive
git push --force-with-lease
```

**2. `.env.claude` ASLA commit'lenmez.** `.gitignore` zaten engelliyor — yine de `git status` ile her commit öncesi kontrol et.

**3. OpenAI usage limit'ini aktive et.** Platform → Billing → Usage limits → soft limit $20, hard limit $50 öneriyle başla.

### Otomatik korumalar (zaten aktif)

- ✅ **Hook**: `tenantResolver.ts`, `docker-compose.yml`, `Caddyfile`, `god-dashboard/**` Edit/Write girişimleri otomatik bloklanır
- ✅ **Subagent rules**: Her subagent kendi boundary'sinde, god-dashboard'a hiçbiri dokunamaz
- ✅ **post-tool-use**: Her `.ts` edit'inden sonra `tsc --noEmit` ve raw Prisma uyarısı
- ✅ **Audit log**: Conductor + her subagent action'ı raporda

---

## 📁 Dosya Haritası

| Yer | Ne |
|-----|-----|
| `.claude/agents/*.md` | 15 subagent (Layer 0-3) |
| `.claude/commands/v7-*.md` | Slash komutlar |
| `.claude/hooks/*.sh` | Pre/post/session-start hook'ları |
| `.claude/settings.json` | Permissions + hook bağlama |
| `.mcp.json` | postgres + github + filesystem + chrome-devtools MCP'leri |
| `.env.claude` | Secret'lar — **git'te değil** |
| `.env.claude.example` | Template |
| `.conductor/state.json` | Conductor state — atomik write |
| `scripts/setup-claude-code.sh` | Bu kurulumun başı |
| `scripts/db-tunnel.sh` | SSH tunnel manuel açıcı |
| `god-dashboard/CLAUDE.md` | İzole tenant — subagent'lara kapalı |
| `CLAUDE.md` | Ana proje rehberi (V7.1) |
| `CLAUDE_CODE_MIGRATION.md` | Bu geçişin detaylı kararları |
| `MAC_SETUP.md` | Uzun versiyon kurulum + troubleshooting |
| `CONDUCTOR_PLAN.md` | Conductor mimari spec |

---

## 🆘 Sorun Çıktıysa

| Belirti | Bak |
|--------|-----|
| `setup-claude-code.sh: command not found` | `chmod +x scripts/setup-claude-code.sh` |
| SSH connection refused | `ssh-copy-id` ile passwordless auth kur, veya `~/.ssh/config`'a host ekle |
| Tunnel açılıyor ama psql connect olmuyor | DB user/pass/dbname doğru mu? `.env.claude`'u tekrar kontrol et |
| MCP "failed to start" | İlk açılış yavaş (npx download). 30s bekle, sohbeti yenile. |
| Subagent'lar görünmüyor | Desktop App'ı tam restart (Cmd+Q sonra aç) |
| `/v7-status` "command not found" | `.claude/commands/v7-status.md` yerinde mi? `ls .claude/commands/v7-*.md` |
| Conductor scheduled task çalışmıyor | Desktop App açık mı? `mcp__scheduled-tasks__list_scheduled_tasks` ile kontrol |
| Hook her edit'i bloklar | Yanlış path mı? `bash -x .claude/hooks/pre-tool-use.sh < /tmp/test.json` ile debug |

Daha detaylı troubleshooting: `MAC_SETUP.md` Bölüm 8.

---

## ✅ Bu kurulum sana ne kazandırdı?

- **Skill → Subagent geçişi**: 15 ayrı subagent, her biri kendi tool whitelist'i ve boundary'siyle
- **Otomatik dosya koruması**: Hook'lar yanlış dosyaları editleme girişimini engelliyor
- **MCP entegrasyonu**: Postgres'i, GitHub'ı, filesystem'i Claude doğrudan kullanabiliyor
- **Conductor**: 2 saatte bir 6 farklı boyutta otonom audit
- **god-dashboard izolasyonu**: Tenant boundary subagent katmanında korunuyor
- **OpenAI standardize**: gpt-4o-mini + text-embedding-3-small 1536, Ollama referansları temizlendi
- **SSH tunnel otomasyonu**: autossh ile resilient bağlantı
- **Tek komut kurulum**: `./scripts/setup-claude-code.sh` her şeyi halleder
