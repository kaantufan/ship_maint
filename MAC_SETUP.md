# Neryth V7.1 — Mac Setup (Claude Code Desktop App)

> Hedef: Bu Mac üzerinde Neryth projesini Claude Code Desktop App ile çalıştırmak. Subagent'lar, MCP server'lar, hook'lar, ve Conductor scheduled task aktif.

---

## 1. Ön Gereksinimler

| Gereksinim | Kontrol komutu | Yoksa |
|-----------|----------------|-------|
| Node.js 22.13+ | `node -v` | `brew install node` |
| npm 10+ | `npm -v` | (Node ile gelir) |
| Git | `git --version` | `xcode-select --install` |
| Postgres CLI | `psql --version` | `brew install postgresql@16` |
| autossh | `which autossh` | `brew install autossh` |
| jq | `which jq` | `brew install jq` |
| Claude Desktop App | menubar'da görünüyor mu? | https://claude.ai/download |

---

## 2. Env Dosyasını Oluştur

```bash
cd ~/Desktop/neryth
cp .env.claude.example .env.claude
```

`.env.claude`'u aç ve şunları doldur:

```bash
# Postgres bağlantısı — SSH tunnel arkasından
NERYTH_DB_HOST=your-server-ip            # Kiralık sunucunun IP'si veya hostname'i
NERYTH_DB_SSH_USER=root                  # Veya senin SSH user'ın
NERYTH_DB_LOCAL_PORT=5433
NERYTH_DB_REMOTE_PORT=5432
NERYTH_DATABASE_URL=postgresql://neryth_user:PAROLA@localhost:5433/neryth
NERYTH_DATABASE_DIRECT_URL=postgresql://neryth_user:PAROLA@localhost:5433/neryth

# OpenAI
OPENAI_API_KEY=sk-proj-...               # https://platform.openai.com/api-keys
OPENAI_CHAT_MODEL=gpt-4o-mini
OPENAI_EMBEDDING_MODEL=text-embedding-3-small

# GitHub MCP (read scope yeter)
GITHUB_TOKEN=ghp_...                     # https://github.com/settings/tokens
```

`.env.claude` zaten `.gitignore`'da (`.env.*` pattern'i ile). Commit'lenmeyecek.

---

## 3. SSH Tunnel'ı Test Et

```bash
chmod +x scripts/db-tunnel.sh           # İlk seferde
./scripts/db-tunnel.sh
```

Başka bir terminal'de:
```bash
psql "$NERYTH_DATABASE_URL" -c 'SELECT 1'
# Beklenen çıktı: " ?column? \n----------\n        1\n(1 row)"
```

Hata alırsan:
- "Connection refused" → SSH host/user yanlış
- "Permission denied" → SSH key/auth eksik (`ssh-copy-id` veya ProxyJump)
- "Port already in use" → Tunnel zaten açık (`lsof -iTCP:5433`)

Tunnel'ı arka plana al:
```bash
./scripts/db-tunnel.sh &
# Durdurmak için: pkill -f 'ssh.*5433:localhost:5432'
```

---

## 4. Claude Code Desktop App Konfigürasyonu

### 4a. Projeyi Aç
- Claude Desktop App'ı aç
- Sol menüden **Workspace folder** olarak `~/Desktop/neryth`'i seç (zaten seçili olmalı)

### 4b. MCP Server'ları Yükle
`.mcp.json` projede; Claude Desktop App `.env.claude`'daki env'leri otomatik enjekte eder.

İlk açılışta Claude şunları soracak:
- `postgres` MCP'ye izin → **Allow**
- `github` MCP'ye izin → **Allow**
- `filesystem` MCP'ye izin → **Allow** (kapsam: `~/Desktop/neryth`)
- `chrome-devtools` MCP'ye izin → **Allow** (browser testing için)

Doğrulama: Yeni bir sohbette
```
List the tables in the postgres MCP.
```
Yanıtta `WorkOrder`, `Facility`, `Embedding` vb. tabloları görmen lazım.

### 4c. Hook'ları Doğrula
SessionStart hook'u otomatik çalışır. Yeni sohbet başlatınca üst tarafta şu çıkmalı:
```
📍 Branch : v7.1
📍 HEAD   : faa5c5d security: tighten CSP ...
🎼 Conductor: last=..., next=..., paused=false, pending=0
🔌 DB tunnel: OPEN on localhost:5433
```

Hook'ları manuel test et:
```bash
chmod +x .claude/hooks/*.sh
./.claude/hooks/session-start.sh
```

---

## 5. Subagent Smoke Test

Yeni bir sohbet aç ve şunu yaz:

> @neryth-analyst — V7.1 codebase'de hangi route'larda raw Prisma kullanılıyor? Hızlıca tara ve listele.

Beklenen: `neryth-analyst` subagent'ı tetiklenir, READ-ONLY taramayla `prisma.$queryRaw` / `$executeRaw` örneklerini listeler.

Sonra:

> @fixer-control — Mevcut HEAD'i v7.1 quality gate'inden geçir.

Beklenen: 14-step gate çalışır, PASS / PASS_WITH_WARNINGS / BLOCKED verdict gelir.

---

## 6. Conductor (Otomatik İyileştirme) Doğrulama

Conductor scheduled task zaten kuruldu — **2 saatte bir** otomatik çalışacak.

Manuel tetiklemek:
```
/v7-conductor-run
```

Veya doğrudan:
> @conductor — Manuel olarak bir cycle çalıştır.

Çalıştıktan sonra:
- `.conductor/state.json` güncellenir (atomik write)
- `reports/conductor/<track>/<timestamp>.md` raporları oluşur
- Yeni karar gerekiyorsa `memory/decision_pending_*.md` dosyaları
- "Neryth Conductor Dashboard" artifact yenilenir

**⚠️ Önemli**: Scheduled task **Claude Desktop App AÇIKKEN** çalışır. Uygulamayı kapattığın sürede çalışmaz; tekrar açtığında kaçırılan run'lar yakalanır.

---

## 7. Günlük Akış

| Ne yaparken | Komut / Davranış |
|------------|-------------------|
| Sabah açılış | `/v7-status` — branch, conductor durumu, tunnel kontrolü |
| Tunnel kapanmışsa | `./scripts/db-tunnel.sh &` |
| Bir feature implement etmek | "@neryth-analyst spec çıkar" → "@neryth-fixer implement et" → "@fixer-control gate'ten geçir" |
| Security review | "@neryth-cybersec aud at" |
| AI/RAG çalışması | "@neryth-ai implement et" → "@neryth-cybersec review" |
| UI değişikliği | "@neryth-ux mobile-first redesign" |
| Conductor'a manuel tetik | `/v7-conductor-run` |
| Production hazırlığı | "@neryth-tester full production gate" |

---

## 8. Troubleshooting

### "Subagent not found"
- `.claude/agents/*.md` dosyaları doğru frontmatter'la mı? `name:` field'ı subagent adıyla eşleşmeli (kebab-case)
- Claude Desktop App'ı kapat-aç (subagent listesi cache'lenir)

### "MCP server failed to start"
- `.env.claude` doğru env'leri içeriyor mu?
- `npx` accessible mi? `which npx`
- İlk çağrıda npx server'ı indirir — internet bağlantısı şart

### "Postgres MCP timeout"
- SSH tunnel açık mı? `lsof -iTCP:5433`
- `NERYTH_DATABASE_URL` doğru mu? Direkt psql ile test et

### "Hook blocks every edit"
- `chmod +x .claude/hooks/*.sh` yaptın mı?
- PROTECTED listesinde olmayan bir dosyayı edit ediyorsan ama yine de blok geliyorsa → `bash -x .claude/hooks/pre-tool-use.sh < /tmp/sample-input.json` ile debug

### "Conductor scheduled task çalışmadı"
- Claude Desktop App açık mıydı? Kapalıysa run kaçırılır, açılışta yakalanır
- `mcp__scheduled-tasks__list_scheduled_tasks` ile listele
- Manuel: `/v7-conductor-run`

### "OpenAI rate limit"
- AI endpoint rate limit (5/min + 100/day per user) — production'da değişmez
- Geliştirme sırasında OpenAI org-level limit'ine takılırsan: usage dashboard'dan kontrol et

---

## 9. Güvenlik Hatırlatmaları

1. **`.env.claude` ASLA commit'lenmez.** `.gitignore` zaten engelliyor.
2. **OpenAI API key sadece backend'de.** Frontend'de görürsen → CRITICAL, hemen rotate et.
3. **SSH tunnel parolası terminal history'de görünebilir** — `HISTCONTROL=ignorespace` kullan, parolalı komutları başında boşlukla yaz.
4. **god-dashboard'a hiçbir subagent dokunmaz.** Sen manuel düzenlersin, hook seni de uyarır.
5. **Conductor sadece plan yazar.** Hiçbir track kod yazmıyor, deploy etmiyor.

---

## 10. Sonraki Adımlar

- [ ] Bu rehberi takip edip her bölümü tıklayarak geçtikten sonra `/v7-status` çalıştır
- [ ] `@neryth-pm` ile ilk gerçek görevi başlat (örn: yeni bir feature spec'i)
- [ ] Conductor ilk 2-3 cycle'ı çalışsın, gelen decision_pending'leri review et
- [ ] V10'a yaklaştığında: `CLAUDE_CODE_MIGRATION.md` Bölüm 10 — Supabase değerlendirme kriterleri
