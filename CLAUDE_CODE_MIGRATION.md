# Neryth → Claude Code Geçiş Planı (v7.1)

> **Durum**: Plan / Onay bekleniyor
> **Hedef**: Mevcut `.claude/skills/` tabanlı yapıyı, Claude Code Desktop App'in native subagent + MCP + hook altyapısına taşımak. v7.1 branch'ı baseline.
> **Çalışma ortamı**: macOS — Claude Desktop App + Claude Code (CLI değil, Desktop App entegrasyonu)

---

## 1. Mevcut Durum (Inventory)

### Skills (`.claude/skills/`)
Bunlar Claude Code'da **skill** değil, **subagent** olmalı — çünkü her birinin ayrı bir kimliği, yetkisi ve araç kısıtlaması var. Skill'ler "yetenek/prosedür" içindir; subagent'lar "rol + tool kısıtı + ayrı context window" içindir.

| Mevcut Skill | Layer | Authority | Hedef Subagent Adı | Tool Whitelist |
|--------------|-------|-----------|--------------------|----------------|
| `neryth_pm` | 0 | READ-ONLY | `neryth-pm` | Task, Read, Grep, Glob, TodoWrite |
| `neryth_analyst` | 1 | READ-ONLY | `neryth-analyst` | Read, Grep, Glob, WebFetch, WebSearch |
| `neryth_fixer` | 2 | READ-WRITE | `neryth-fixer` | Read, Edit, Write, Grep, Glob, Bash |
| `neryth_cybersec` | 2 | READ-WRITE | `neryth-cybersec` | Read, Edit, Grep, Glob, Bash, WebFetch |
| `neryth_ux` | 2 | READ-WRITE | `neryth-ux` | Read, Edit, Write, Grep, Glob, Bash |
| `neryth_ai` | 2 | READ-WRITE | `neryth-ai` | Read, Edit, Write, Grep, Glob, Bash, WebFetch |
| `fixer_control` | 2 | READ-ONLY | `fixer-control` | Read, Grep, Glob, Bash (sadece tsc/eslint/test) |
| `neryht_tester` | 2 | READ-ONLY | `neryth-tester` | Read, Grep, Glob, Bash (test/load only) |

### Commands (`.claude/commands/`)
- v5-* komutları (8 adet) — **silinecek** (legacy)
- v6-* komutları (12 adet) — v7.1'e refactor
- gate komutları (quality-gate, final-gate, ship-decision) — korunacak, v7.1 metriklerine güncellenecek

### Settings
- `settings.json` — proje-wide permissions, ✅ korunacak (ufak güncelleme)
- `settings.local.json` — Windows path'leri içeriyor, macOS'a paralel bir versiyon eklenecek

---

## 2. Hedef Yapı

```
.claude/
├── agents/                       ← YENİ — Subagent'lar buraya
│   ├── neryth-pm.md
│   ├── neryth-analyst.md
│   ├── neryth-fixer.md
│   ├── neryth-cybersec.md
│   ├── neryth-ux.md
│   ├── neryth-ai.md
│   ├── fixer-control.md
│   └── neryth-tester.md
├── commands/                     ← v7.1'e güncellenmiş slash komutlar
│   ├── v7-run.md
│   ├── v7-phase{1..N}.md
│   ├── v7-quality-gate.md
│   ├── v7-final-gate.md
│   └── v7-ship-decision.md
├── hooks/                        ← YENİ — Otomatik kontroller
│   ├── pre-tool-use.sh           (dokunulmaz dosya guard)
│   ├── post-tool-use.sh          (tsc + eslint)
│   └── tenant-isolation-check.sh (Prisma kullanım kontrolü)
├── skills/                       ← İKİNCİL — Sadece prosedürel "nasıl yapılır" skill'leri
│   ├── tenant-prisma-pattern/    (yeni — "bu kalıbı kullan" skill'i)
│   ├── i18n-key-add/             (yeni — i18n key ekleme prosedürü)
│   └── facility-feature-gate/    (yeni — feature gating)
├── settings.json
├── settings.local.json
└── ../.mcp.json                  ← YENİ — MCP server config (repo root)
```

---

## 3. Subagent Frontmatter Standardı

Her subagent dosyası `.claude/agents/{name}.md` formatında olacak:

```markdown
---
name: neryth-fixer
description: "PROACTIVELY use for V7.1 feature implementation, RBAC, modules, i18n. Multi-tenant safe code."
tools: Read, Edit, Write, Grep, Glob, Bash
model: sonnet
---

# Neryth Fixer — V7.1 Implementation Lead

## Identity
...

## Boundaries (HARD RULES)
- NEVER edit: docker-compose.yml, Caddyfile, tenantResolver.ts
- ALWAYS use req.tenantPrisma, never raw `prisma`
- Multi-facility queries MUST filter by facilityId

## When PM Invokes You
...

## Quality Self-Check Before Returning
...
```

**Kritik fark**: `description` alanına "PROACTIVELY use for X" yazmak, Claude'un otomatik delegation yapmasını sağlar. PM agent'ı `Task` tool'u ile çağırırken bu metni kullanır.

---

## 4. MCP Server Konfigürasyonu

**Mimari notlar** (kullanıcı kararları):
- **AI provider**: OpenAI GPT-4o mini (Ollama YOK, lokal LLM YOK). Backend `openai` SDK ile direkt çağıracak.
- **Postgres**: Self-hosted, kiralık sunucuda. Geliştirme makinesinden **SSH tunnel** ile lokal port'a forward edilir. Supabase'e şimdilik geçilmiyor (Bölüm 10'a bakınız).
- **Embeddings**: OpenAI `text-embedding-3-small` (1536 dim) veya `text-embedding-3-large` (3072 dim) — pgvector kolonu buna göre boyutlanacak.

### 4.1 SSH Tunnel Setup
Postgres MCP'nin lokal port'tan erişebilmesi için tunnel önce açılmalı. `scripts/db-tunnel.sh`:

```bash
#!/bin/bash
# SSH tunnel to self-hosted Postgres
# Usage: ./scripts/db-tunnel.sh
SSH_HOST="${NERYTH_DB_HOST:-your-server-ip}"
SSH_USER="${NERYTH_DB_SSH_USER:-root}"
LOCAL_PORT="${NERYTH_DB_LOCAL_PORT:-5433}"
REMOTE_PORT="${NERYTH_DB_REMOTE_PORT:-5432}"

echo "Opening SSH tunnel: localhost:${LOCAL_PORT} → ${SSH_HOST}:${REMOTE_PORT}"
ssh -N -L "${LOCAL_PORT}:localhost:${REMOTE_PORT}" "${SSH_USER}@${SSH_HOST}"
```

`autossh` daha sağlam (kopukluk olunca yeniden bağlanır):
```bash
brew install autossh
autossh -M 0 -N -L 5433:localhost:5432 -o "ServerAliveInterval 30" root@your-server
```

### 4.2 `.mcp.json` (repo root)

```json
{
  "mcpServers": {
    "postgres": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres", "${NERYTH_DATABASE_URL}"]
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}"
      }
    },
    "filesystem": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "/Users/kaantufan/Desktop/neryth"
      ]
    },
    "chrome-devtools": {
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp"]
    }
  }
}
```

`.env.claude.example`:
```
# Postgres via SSH tunnel — tunnel önce açılmalı (scripts/db-tunnel.sh)
NERYTH_DATABASE_URL=postgresql://neryth_user:STRONG_PASSWORD@localhost:5433/neryth

# OpenAI — RAG ve chatbot için
OPENAI_API_KEY=sk-proj-...
OPENAI_CHAT_MODEL=gpt-4o-mini
OPENAI_EMBED_MODEL=text-embedding-3-small

# GitHub — PR / issue MCP için (sadece read scope yeterli)
GITHUB_TOKEN=ghp_...
```

> ⚠️ `.env.claude` MUTLAKA `.gitignore`'da olacak. Sadece `.env.claude.example` commit'lenir.

**Neden bu MCP'ler?**
- **postgres** → Prisma şema sorguları, migration kontrolleri, RAG embedding tablosunu doğrudan inceleme
- **github** → PR açma, issue/branch listeleme, v7.1 diff'leri (Chrome bağlanmadığı için bu kritik)
- **filesystem** → ek kontrol katmanı (read-only subagent'lar için)
- **chrome-devtools** → `/v7-quality-gate` browser testing — Chrome bağlanmasa bile MCP üzerinden CDP açılabilir

**Not**: OpenAI için ayrı MCP gerekmez — backend zaten `openai` SDK'sıyla çağırıyor. Claude Code agent'ları sadece kodu yazar/okur, runtime'da çağırmaz.

---

## 5. Hooks (Otomasyon)

`.claude/hooks.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{
          "type": "command",
          "command": ".claude/hooks/pre-tool-use.sh"
        }]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{
          "type": "command",
          "command": ".claude/hooks/post-tool-use.sh"
        }]
      }
    ],
    "SessionStart": [
      {
        "hooks": [{
          "type": "command",
          "command": "git status --short && git branch --show-current"
        }]
      }
    ]
  }
}
```

### Hook script'leri

**`pre-tool-use.sh`** — Dokunulmaz dosya guard:
```bash
#!/bin/bash
# Reads JSON from stdin, extracts file_path, blocks if forbidden
PROTECTED=(
  "docker-compose.yml"
  "Caddyfile"
  "backend/src/middleware/tenantResolver.ts"
  "backend/vitest.config.ts"
)
INPUT=$(cat)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
for p in "${PROTECTED[@]}"; do
  if [[ "$FILE" == *"$p"* ]]; then
    echo '{"decision":"block","reason":"PROTECTED FILE — see CLAUDE.md \"Things to NOT Touch\""}' >&2
    exit 2
  fi
done
exit 0
```

**`post-tool-use.sh`** — Type check + lint:
```bash
#!/bin/bash
INPUT=$(cat)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
case "$FILE" in
  backend/*.ts)
    (cd backend && npx tsc --noEmit 2>&1 | head -20) ;;
  frontend/*.ts|frontend/*.tsx)
    (cd frontend && npx tsc --noEmit 2>&1 | head -20) ;;
esac
exit 0
```

**`tenant-isolation-check.sh`** — Prisma raw query tarama:
```bash
#!/bin/bash
# Sadece backend/src altında çalıştırılır
VIOLATIONS=$(grep -rn 'prisma\.\$queryRaw\|prisma\.\$executeRaw' backend/src/ --include="*.ts" | \
             grep -v 'tenantPrisma' || true)
if [ -n "$VIOLATIONS" ]; then
  echo "⚠️  Tenant isolation violation:"
  echo "$VIOLATIONS"
fi
```

---

## 6. v7.1 Plan Refactor (v6 → v7.1)

v7.1 branch'ı analiz edilince güncellenecek bölümler:
- `CLAUDE.md` → Tech Stack, Agent Hierarchy, Phase Commands
- `.claude/commands/v7-phase{N}.md` → Her faz için yeni AC'ler
- `MULTI_SECTOR_PLAN_V7.1.html` → Yeni feature'lar, deprecation'lar

> **Bu adım v7.1 içeriği elimde olunca tamamlanacak.**

---

## 7. Mac Kurulum Adımları

1. **Claude Desktop App** zaten kurulu olmalı (sen kullanıyorsun)
2. Workspace folder olarak `~/Desktop/neryth` seçili (✅ zaten)
3. `.env.claude` dosyası oluştur (gitignore'a ekle):
   ```
   DATABASE_URL=postgresql://...
   GITHUB_TOKEN=ghp_...
   OLLAMA_HOST=http://localhost:11434
   ```
4. Postgres lokal çalışıyor mu: `pg_isready`
5. MCP server'ları test et: Claude Desktop ayarlardan MCP listesini gör
6. İlk subagent çağrısı: yeni bir sohbette `neryth-analyst` ile codebase analizi iste
7. Quality gate smoke test: `/v7-quality-gate` komutunu çalıştır

---

## 8. Geçiş Sırası (Önerilen)

1. ✅ Envanter (bu doküman)
2. ⏳ v7.1 branch'ı checkout + diff analizi
3. `.claude/agents/` dizini oluştur, 8 subagent'ı yaz
4. `.mcp.json` ve `.env.claude.example` oluştur
5. `.claude/hooks/` script'lerini yaz + `hooks.json` aktive et
6. v6 komutlarını v7.1'e refactor et
7. `CLAUDE.md` güncellemesi (v7.1 agent hierarchy)
8. Smoke test: yeni bir Claude Code sohbetinde tüm subagent'ları sırayla çağır
9. v5/v6 legacy dosyaları temizle (arşivle)

---

## 9. Karar Verilmiş Konular

- ✅ **AI provider**: OpenAI GPT-4o mini (Ollama yok). Embedding `text-embedding-3-small`. neryth-ai subagent'ı buna göre güncellenecek.
- ✅ **Database**: Self-hosted Postgres, kiralık sunucuda. Geliştirme SSH tunnel ile (`localhost:5433`). Supabase V10'da yeniden değerlendirilir.
- ⏳ **v7.1 içeriği**: Branch çekilince açılacak — yeni feature'lar, sektör değişiklikleri, deprecation'lar.
- ❓ **god-dashboard**: Tahminim — Claude Code agent'larından izole, ayrı CLAUDE.md ile. Senin onayını bekliyor.

---

## 10. Supabase Geçişi — Sonraki Karar (V10)

Şu an self-hosted Postgres'te kalıyoruz. **V10 (Production Polish) fazında** şu kriterler oluşursa Supabase'e geçilir:

| Tetik | Açıklama |
|-------|----------|
| Backup/restore otomasyon ihtiyacı | Self-hosted'da `pg_dump` cron + S3 backup yazmak yerine Supabase'in PITR'i daha hızlı |
| Bağlantı limitleri | Concurrent user 100+'a çıkıyorsa Supabase'in PgBouncer'ı out-of-the-box |
| Tenant başına RLS isteği | Prisma extension + RLS double-layer güvenlik için |
| SLA gereksinimi | %99.9 uptime taahhüdü gerekirse Supabase Pro plan zaten veriyor |

**Migration adımları (referans, ileride)**:
1. Supabase project oluştur, EU region (lokasyon kritik)
2. `pg_dump -Fc` ile mevcut DB'yi alıp `pg_restore` ile Supabase'e yükle (pgvector dahil)
3. Prisma `DATABASE_URL` + `directUrl` ayarla (pooled + direct)
4. Connection pooling: transaction mode (Prisma için önerilen)
5. RLS policies (opsiyonel, tek tek tablo bazında)
6. Frontend `realtime` özelliği — bildirim modülünde devreye al
7. Cutover: blue/green, eski sunucuyu 1 hafta paralel tut

---

## 11. Riskler & Etki Azaltma

| Risk | Etki | Etki Azaltma |
|------|------|--------------|
| Hook'lar yanlış dosyayı bloklar | Geliştirme yavaşlar | Whitelist + `exit 1` yerine `exit 2` (warning) ile başla |
| Subagent'lar yanlış delegation yapar | Yanlış araçla yanlış iş | `description` field'ında PROACTIVE keyword'ünü dikkatli kullan |
| MCP secret'ları repoya kaçar | Güvenlik açığı | `.env.claude` mutlaka `.gitignore`'da |
| v7.1 commit history kaybı | Geri dönüş zorlaşır | Geçiş öncesi `claude-code-migration` branch'ı aç |
| SSH tunnel kopuyor | DB erişimi yok, MCP fail | `autossh` + `ServerAliveInterval` + `systemd` veya `launchd` ile auto-restart |
| OpenAI API key sızdırılır | Beklenmedik maliyet | Sadece backend env'inde, asla frontend bundle'a koyma. Usage limit aktif et |
| OpenAI rate limit / outage | RAG/chatbot durur | Backoff + queue (BullMQ) + circuit breaker; ileride fallback API (Anthropic, Mistral) |
