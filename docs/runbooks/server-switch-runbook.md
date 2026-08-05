# Server Switch Operator Runbook

Bu runbook [`../../neryth_server_switch_plan.md`](../../neryth_server_switch_plan.md) kararlarını
uygular. Çelişkide master plan kazanır. Komutlardaki `<...>` değerleri önce read-only çözülür;
shell history’ye secret yazılmaz.

## 0. Roller ve incident kaydı

- **Release operator:** komutları çalıştırır, canlı doğrulamayı kaydeder.
- **Owner/GO authority:** external mutation ve GO/NO-GO kararını verir.
- **Independent reviewer:** SHA, isolation, recovery ve mail kanıtını doğrular.
- **On-call:** `support.neryth@gmail.com` kanalına gerçek alarm teslimini teyit eder.

Incident belgesine pencere, exact SHA, branch/overlay, eski/yeni origin, karar sahipleri ve rollback
sınırı yazılmadan başlanmaz. Aynı kişi tek başına operator + reviewer + GO authority olamaz.

## 1. Local release hazırlığı

```bash
git status --short --branch
git rev-parse HEAD
git worktree list --porcelain
```

Kullanıcının mevcut modified/untracked dosya listesi kanıta kaydedilir. Bu dosyalar stage, clean,
revert veya delete edilmez. Temiz worktree’de `server_switch` exact SHA kalite kapıları çalışır:

```bash
cd backend
npx tsc --noEmit
npm run build
npm run lint
npm test

cd ../frontend
npm run build
npm run lint
npm test

cd ..
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:page-identity
node scripts/check-ops-security.cjs
npm run test:e2e
```

Runtime hazırsa release rehearsal ve 100 VU profile ayrıca koşar. Full log, exit status ve exact SHA
saklanır. Herhangi bir Critical/Important review bulgusu veya tenant/facility/RBAC hatası NO-GO’dur.

## 2. Canlı baz ve overlay kararı

Sunucuya yalnız SSH alias ile bağlanılır:

```bash
ssh neryth
cd /home/kaan/neryth
git rev-parse HEAD
cat "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/deployed-sha"
git fetch --all --prune
git rev-parse "origin/<release-branch>"
```

Üç SHA aynı release çizgisinde değilse `server_switch` doğrudan deploy edilmez. Local temiz worktree’de
canlı SHA bazlı `release/server-switch-YYYYMMDD` overlay oluşturulur; yalnız review edilmiş commit’ler
cherry-pick edilir ve Bölüm 1 tamamen tekrar edilir.

```bash
git switch --detach <verified-live-sha>
git switch -c release/server-switch-YYYYMMDD
git cherry-pick <reviewed-commit-1> <reviewed-commit-2>
```

Overlay SHA ayrıca review edilir. Push/deploy ayrı yetki gerektiriyorsa burada durulur.

## 3. Provider ve secret preflight — mutation yok

- Hostinger SKU: KVM 4, Germany, Ubuntu 24.04 LTS.
- Cloudflare zone/origin/TTL/token scope read-only.
- App B2 bucket ve backup B2 bucket isimleri farklı.
- App ve backup application key kimlikleri farklı.
- Backup policy: private, SSE-B2 AES256, Object Lock, lifecycle ve exact capability allowlist.
- SMTP ve invitation SendGrid API key farklı.
- SPF/DKIM/DMARC kayıtları authoritative DNS üzerinden read-only doğrulanmış.
- Sentry probe ve independent uptime heartbeat URL’leri kasada.

İlk Hostinger/Cloudflare/B2/SendGrid/Sentry değişikliğinden hemen önce owner onayı alınır.

## 4. Boş Hostinger host bootstrap

Önce inventory dosyası owner-only oluşturulur ve hedef değerleri ikinci kişi doğrular. Sonra:

```bash
sudo ./scripts/bootstrap-host.sh --dry-run \
  --inventory /etc/neryth/host-bootstrap.inventory.json
```

Dry-run yanlış host, disk, OS, interface, yönetim kullanıcısı veya SSH kaynağı gösterirse durulur.
Apply external mutation’dır; açık onaydan sonra aynı inventory ile:

```bash
sudo ./scripts/bootstrap-host.sh --apply \
  --inventory /etc/neryth/host-bootstrap.inventory.json
```

Yeni ayrı SSH oturumu açılmadan mevcut root oturumu kapatılmaz. Dış ağdan scan yapılır: yalnız
izinli SSH kaynağı ile 80/443 görünür; DB/Redis/worker portu görünmez. Docker `DOCKER-USER`, UFW,
unattended upgrades, time sync, journal ve timer’lar read-back edilir.

## 5. Production env doğrulama

`.env.production.example` yeni owner-only `.env` için checklist’tir. Gerçek değer yazarken:

```bash
install -m 600 /dev/null .env
```

Editör/parola kasası kullanılır; shell `export SECRET=...`, CLI `--password ...` veya chat kullanılmaz.

Zorunlu release değerleri:

- `CUTOVER_WRITE_MODE=blocked`;
- `STORAGE_PROVIDER=s3` ve private app bucket;
- ayrı immutable `B2_BUCKET` recovery yapılandırması;
- PostgreSQL WAL archive parametreleri;
- SMTP/SendGrid sender, reply-to, envelope-from, webhook/correlation rotation;
- `ALERT_EMAIL_TO=support.neryth@gmail.com`;
- `ALERT_EMAIL_REQUIRED=true`, `SENTRY_PROBE_REQUIRED=true`,
  `INDEPENDENT_UPTIME_REQUIRED=true`;
- pinned `PITR_POSTGRES_IMAGE` ve `PITR_APP_IMAGE` digest’leri.

Env izinleri, boş required alanlar ve credential reuse check edilir; içerik loglanmaz.

Production `.env` ve local mail transport yapılandırıldıktan sonra schedule installer dry-run edilir:

```bash
sudo ./scripts/install-production-schedules.sh --dry-run \
  --project-dir /home/kaan/neryth --run-as kaan --state-dir /var/lib/neryth
```

Apply; deploy, ilk backup/WAL/PITR seti ve monitor green olmadan yapılmaz.

## 6. İlk boş-host deploy

Sunucuda, exact branch ve full SHA ile:

```bash
./scripts/deploy.sh --bootstrap-empty-host \
  --branch <release-branch> \
  --expected-sha <full-40hex>
```

Bu kip `--skip-backup`, `--resume-forward` ve `PREVIOUS_RELEASE_SHA` ile birlikte kullanılmaz.
Script mevcut Neryth state/container/prod DB görürse durmalıdır.

Başarı read-back:

```bash
git rev-parse HEAD
cat "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/deployed-sha"
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/release-image-digests.json"
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml exec -T db \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc \
  "SELECT current_setting('server_version_num'), extversion FROM pg_extension WHERE extname='vector';"
```

SHA ve backend/worker/frontend running image ID’leri marker ile exact eşleşmezse NO-GO.

## 7. İlk platform admin

Control plane boşluğu ve bootstrap-policy endpoint’i doğrulandıktan sonra production backend TTY’de:

```bash
docker compose -f docker-compose.prod.yml exec backend \
  npm run bootstrap:platform-admin -- \
  --email <platform-admin-email> \
  --name <platform-admin-name>
```

Parola komut argümanı/env/stdin flag’i yoktur; iki gizli TTY prompt kullanılır. İkinci çalıştırma ve
concurrent yarış reddedilmelidir. İlk login’de passkey ve recovery enrollment tamamlanmadan privileged
session kabul edilmez.

## 8. Backup, WAL ve PITR commissioning

Önce dry-run:

```bash
./scripts/wal-archive.sh --archive --dry-run
./scripts/pitr-base-backup.sh --dry-run
```

Provider mutation onayı sonrası ilk setler:

```bash
./scripts/backup.sh
./scripts/wal-archive.sh --archive
./scripts/pitr-base-backup.sh
./scripts/wal-archive.sh --status
```

State marker’lar owner-only ve fresh olmalıdır:

```bash
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/last-backup.json"
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/last-wal-archive.json"
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/last-pitr-base.json"
```

Seçilen signed base set ve geçmiş bir UTC hedefiyle disposable drill:

```bash
./scripts/pitr-drill.sh \
  --set-id base_YYYYMMDD_HHMMSS \
  --target-utc YYYY-MM-DDTHH:MM:SSZ \
  --evidence reports/pitr-drill-YYYYMMDD.json
```

Evidence `status=passed`, signature/hash/vector/migration/data/application checks green ve süre
14.400 saniyenin altında olmalıdır.

## 9. Kimlik ve mail commissioning

Secret/token değerleri yalnız process environment veya güvenli secret injection ile sağlanır.
Komut history’ye inline assignment yazılmaz.

### Faz 1 — provision

```bash
node scripts/commission-identity-email.mjs \
  --mode live --phase provision \
  --output reports/commission-identity-email-provision.json
```

Bu faz admin login, `/register` 403, legacy personnel create 400, tenant-access create/view ve unknown
forgot-password anti-enumeration kontrolünü yapar. Invitation gerçek inbox’ta alınınca token kasaya
alınır; kanıt dosyasına yazılmaz.

### Faz 2 — activate

```bash
node scripts/commission-identity-email.mjs \
  --mode live --phase activate \
  --output reports/commission-identity-email-activate.json
```

Verification consume/replay, ilk parola, member login, wrong-current, reuse, change, eski parola
reddi ve reset mail dispatch kontrol edilir.

### Faz 3 — reset ve final manual gate

Reset token gerçek inbox’tan kasaya alındıktan; provider panelinde delivered/deferred/bounce/complaint
testleri ve SPF/DKIM/DMARC header’ları incelendikten sonra manual assertion env değerlerinin tümü
`pass` ve `COMMISSION_REQUIRE_MANUAL_ASSERTIONS=true` olacak şekilde:

```bash
node scripts/commission-identity-email.mjs \
  --mode live --phase reset \
  --output reports/commission-identity-email-reset.json
```

Evidence yalnız SHA, event hash, status/süre ve redacted domain içerir. Token, parola, bearer header,
CSRF değeri ve tam email görürsen kanıt geçersizdir ve ilgili secret döndürülür.

## 10. Monitor ve alarm testi

```bash
./scripts/monitor.sh
```

Release SHA/image, container, API/SPA, DB/Redis/worker, disk/memory/TLS, queue lag, SendGrid freshness,
backup/WAL, Sentry ve independent heartbeat green olmalıdır. Ardından kontrollü tek check bozulur;
monitor non-zero çıkmalı ve `ALERT_EMAIL_TO` gerçek kanalına alarm ulaşmalıdır. Check eski haline getirilip
monitor tekrar green çalıştırılır. Secret URL/loglanmaz.

Bu kanıtlar green olduktan ve host mutation onayı alındıktan sonra schedule’lar etkinleştirilir:

```bash
sudo ./scripts/install-production-schedules.sh --apply \
  --project-dir /home/kaan/neryth --run-as kaan --state-dir /var/lib/neryth
systemctl list-timers 'neryth-*'
```

Monitor 5 dakikada, WAL saatte, logical backup gecelik ve physical PITR base haftalık çalışır.
Next/last run ve ilk servis çıktıları `journalctl -u <unit>` ile read-back edilir.

## 11. T-24 saat freeze

- Release SHA ve image digest dondurulur.
- Eski/yeni origin health, backup ve PITR green.
- Cloudflare read-only preflight tekrar edilir.
- Open incident, stale backup/WAL veya queue backlog yok.
- GO authority ve pre/post-write rollback kararı imzalanır.
- `CUTOVER_WRITE_MODE=blocked` test edilir.

## 12. Pazar 02:00–04:00 cutover

### 01:45

```bash
./scripts/set-cutover-write-mode.sh \
  --mode blocked --expected-sha <full-40hex>
```

Yeni origin POST/PUT/PATCH/DELETE ve provider callback’lerinde canonical 503 döndürmelidir. Eski origin
source of truth’tür. Final signed backup alınır.

### 02:00

Owner’ın Cloudflare mutation onayından sonra origin exact yeni IP’ye çevrilir. Cache purge yalnız
scope’u doğrulanmış token ve gereken URL/zone için yapılır. Farklı ağlardan DNS, certificate,
landing, SPA, API ve blocked-write kontrol edilir.

### 02:00–03:00

Tam 60 dakika yeni sistem blocked kalır. Monitor sürekli green; iki tenant isolation smoke, login,
read/session, signed webhook retry ve queue observation tamamlanır. Kritik hata varsa yeni sistem
blocked bırakılır ve DNS eski origin’e çevrilir.

### 03:00

Tüm GO kayıtlarından sonra:

```bash
./scripts/set-cutover-write-mode.sh \
  --mode enabled --expected-sha <full-40hex>
```

İlk kontrollü write tenant A test work order’dır. Tenant B erişimi reddedilir. Bu ilk başarılı write
post-write rollback sınırını başlatır ve timestamp incident belgesine yazılır.

### 03:00–04:00

Invitation/mail feedback, forgot/reset/change password, work order, photo/manual/RAG, scheduler ve
queue drain doğrulanır. Error rate/p95, DB connections/locks, disk/memory gözlenir.

## 13. Rollback komut disiplini

### İlk write öncesi

Yeni sistem blocked kalır; Cloudflare eski origin’e alınır; dışarıdan eski health ve write doğrulanır.
Yeni state/loglar korunur.

### İlk write sonrası

DNS-only rollback **çalıştırılmaz**. Incident commander şu kararlardan birini seçer:

- exact image üzerinde forward-fix;
- migration/write etkisi analiz edilmiş image rollback;
- signed backup/WAL ile PITR;
- owner onaylı kayıt envanteri + veri uzlaştırma.

Hiçbiri otomatik değildir. Production restore veya veri mutation’ından hemen önce ayrıca açık onay
alınır.

## 14. Yedi günlük observation ve retirement

Eski uygulama kapalı/read-only, altyapı ayakta tutulur. Her gün monitor, nightly backup, WAL freshness,
mail feedback, queue ve resource trendleri imzalanır. En az bir ek PITR drill geçer. Yedinci gün owner
ayrı retirement onayı vermeden eski sunucu/Supabase kapatılmaz veya secret/file silinmez.

Retirement onayı sonrası:

- eski provider credential’ları revoke/rotate;
- eski compute ve Supabase kapatma;
- bilinen credential backup dosyalarının hedefi read-only çözülüp güvenli kaldırma;
- commissioning test hesaplarını deactivate;
- envanter, on-call ve recovery runbook’unu güncelleme.

Silinen her materyal, kapsamı ve recovery durumu incident kaydına yazılır.
