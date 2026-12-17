# Server Switch Operator Runbook

Bu runbook [`../../neryth_server_switch_plan.md`](../../neryth_server_switch_plan.md) kararlarını
uygular. Çelişkide master plan kazanır. Komutlardaki `<...>` değerleri önce read-only çözülür;
shell history’ye secret yazılmaz.

## Pilot için bağlayıcı sıfır-yeni-ödeme politikası

Bu pilot politikası uygulama dosyalarını local Docker storage’da tutar ve logical recovery setlerini
FileVault açık owner Mac’e encrypted pull ile taşır (`BACKUP_OFFSITE_MODE=owner-mac-pull`).
**Logical backup is not WAL/PITR recovery.** Mevcut WAL archive ve physical PITR base yolları yalnız B2/rclone
desteklediği için owner-Mac recovery chain bir external/source gap’tir ve owner-Mac cutover is NO-GO.
Mail yalnız mevcut Gmail SMTP hesabından gönderilir; SendGrid SMTP ve event webhook yolları disabled
kalır. AI, owner’ın mevcut prepaid OpenAI bakiyesiyle enabled kalır; auto-reload ve yeni kredi satın
alma kapalıdır. Ücretli B2 aktivasyonu bu runbook tarafından yetkilendirilmez ve eksik WAL/PITR
kanıtının yerine geçirilmez. Gap kapatılıp ayrı review/GO alınmadan write açılmaz; sonrasında yeni
Hostinger sistemi 24–72 saat gözlenir. Exact-SHA recovery chain ve post-write observation PASS olmadan
DataHost iptal edilmez. Ayrıntılı release authority
[`zero-cost-customer-pilot.md`](zero-cost-customer-pilot.md) belgesidir.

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

Kaynak sunucuya yalnız rollback için korunan eski SSH alias ile bağlanılır:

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
- Application storage: shared owner-only local Docker `uploads` volume; exact capacity ve backup
  coverage read-only doğrulanır.
- Logical recovery only: signed/encrypted local set + `owner-mac-pull`; server preflight provider/B2
  çağrısı yapmaz. Bu kanıt WAL archive veya physical PITR base/drill kanıtı değildir.
- SMTP: mevcut Gmail SMTP hesabı; dedicated app password secret store’dan runtime’da inject edilir.
- `SENDGRID_INVITATION_SMTP_ENABLED=false` ve `SENDGRID_EVENT_WEBHOOK_ENABLED=false` read-back edilir.
- AI enabled; mevcut prepaid OpenAI balance kullanılır, auto-reload kapalı read-back edilir.
- SPF/DKIM/DMARC kayıtları authoritative DNS üzerinden read-only doğrulanmış.
- Sentry probe ve independent uptime heartbeat URL’leri kasada.

İlk Hostinger/Cloudflare/Sentry değişikliğinden hemen önce owner onayı alınır. Bu runbook B2 veya
SendGrid activation/purchase yetkisi vermez.

## 4. Boş Hostinger host bootstrap

Önce inventory dosyası root-owned, owner-only (`0600`) oluşturulur ve hedef değerleri ikinci kişi
doğrular. Repository checkout'u hedefe güven varsayımı değildir: bootstrap scripti **ve onun
source ettiği** `scripts/lib/bootstrap-ssh-confirmation.sh`, trusted exact release SHA'dan birlikte
aktarılıp hedefte checksum ile doğrulanır. Bu aktarım yalnız mevcut ayrıcalıklı console/root SSH
oturumu üzerinden, SSH sertleştirmesinden önce yapılır:

```bash
# Trusted, reviewed exact release checkout'unda; <full-40hex> ile eşleşmezse dur.
test "$(git rev-parse HEAD)" = <full-40hex>
git diff --quiet -- scripts/bootstrap-host.sh scripts/lib/bootstrap-ssh-confirmation.sh
git diff --cached --quiet -- scripts/bootstrap-host.sh scripts/lib/bootstrap-ssh-confirmation.sh
bootstrap_stage="$(mktemp -d)"
install -d "$bootstrap_stage/scripts/lib"
cp scripts/bootstrap-host.sh "$bootstrap_stage/scripts/"
cp scripts/lib/bootstrap-ssh-confirmation.sh "$bootstrap_stage/scripts/lib/"
(cd "$bootstrap_stage" && shasum -a 256 \
  scripts/bootstrap-host.sh scripts/lib/bootstrap-ssh-confirmation.sh > SHA256SUMS)
tar -C "$bootstrap_stage" -czf "$bootstrap_stage/bootstrap.tar.gz" scripts SHA256SUMS

# Reinstall sonrasında Hostinger hPanel/console'dan bağımsız olarak görülen ED25519
# fingerprint'i tam yazılır. hPanel/console ile aynı ağdan gelen SSH yanıtı güven kaynağı değildir.
EXPECTED_ED25519_FINGERPRINT='SHA256:<exact-hpanel-console-ed25519-fingerprint>'
PINNED_KNOWN_HOSTS=/absolute/owner-only/path/neryth-candidate-known_hosts
install -d -m 700 "$(dirname "$PINNED_KNOWN_HOSTS")"
install -m 600 /dev/null "$PINNED_KNOWN_HOSTS"
# Bu ayrı fetch henüz güvenilir değildir: yalnız exact hPanel/console fingerprint karşılaştırması
# başarılı olursa dedicated known_hosts olur. TOFU ve host-key accept/update seçenekleri yasaktır.
ssh-keyscan -p <inventory-ssh-port> -t ed25519 <candidate-ip> > "$PINNED_KNOWN_HOSTS"
test "$(wc -l < "$PINNED_KNOWN_HOSTS")" -eq 1
FETCHED_ED25519_FINGERPRINT="$(ssh-keygen -lf "$PINNED_KNOWN_HOSTS" -E sha256 | \
  awk '$4 == "(ED25519)" { print $2; exit }')"
test "$FETCHED_ED25519_FINGERPRINT" = "$EXPECTED_ED25519_FINGERPRINT" || {
  rm -f -- "$PINNED_KNOWN_HOSTS"
  echo 'Candidate ED25519 fingerprint does not match independent Hostinger hPanel/console value.' >&2
  exit 1
}
chmod 600 "$PINNED_KNOWN_HOSTS"

# Candidate hostta yalnız root-owned staging dizini; aktarım sonunda checksum read-back zorunlu.
SSH_PINNING_OPTS="-o StrictHostKeyChecking=yes -o UserKnownHostsFile=/absolute/owner-only/path/neryth-candidate-known_hosts"
ssh $SSH_PINNING_OPTS -p <inventory-ssh-port> root@<candidate-ip> \
  'install -d -m 700 -o root -g root /root/neryth-bootstrap'
scp $SSH_PINNING_OPTS -P <inventory-ssh-port> "$bootstrap_stage/bootstrap.tar.gz" \
  root@<candidate-ip>:/root/neryth-bootstrap/
ssh $SSH_PINNING_OPTS -p <inventory-ssh-port> root@<candidate-ip> \
  'cd /root/neryth-bootstrap && tar -xzf bootstrap.tar.gz && sha256sum -c SHA256SUMS'
```

`sha256sum -c` iki dosya için de `OK` üretmeden devam edilmez. Bu komutlar dışında transfer
bundle'ına dosya eklenmez; local temporary staging, başarılı doğrulamadan sonra güvenli biçimde
silinir. Hedefte bundan sonra `/root/neryth-bootstrap/scripts/bootstrap-host.sh` çalıştırılır.

KVM 4 kararının bu planda sayısal CPU/RAM/disk alt sınırı yoktur; bu nedenle script uydurma bir
eşik uygulamaz. Root dry-run Ubuntu 24.04, interface, effective SSH port, CPU, RAM, root disk ve
hostname değerlerini salt-okunur JSON receipt olarak basar; operator bunları satın alınan SKU
receipt'iyle karşılaştırır. Non-root local dry-run yalnız inventory JSON doğrulama sonucu üretir.

Sonra:

```bash
sudo /root/neryth-bootstrap/scripts/bootstrap-host.sh --dry-run \
  --inventory /etc/neryth/host-bootstrap.inventory.json
```

Dry-run yanlış host, disk, OS, interface, yönetim kullanıcısı veya SSH kaynağı gösterirse durulur.
Apply external mutation’dır; açık onaydan sonra aynı inventory ile ilk faz çalışır:

```bash
sudo /root/neryth-bootstrap/scripts/bootstrap-host.sh --apply \
  --inventory /etc/neryth/host-bootstrap.inventory.json
```

Apply preflight inventory’deki `sshPort` değerinin mevcut effective `sshd -T` portlarından biri
olduğunu zorunlu kılar; bootstrap SSH portu taşımaz. Beklenen `SSH_ACCESS_CONFIRMATION_REQUIRED` ve
exit `10`dur. İlk faz state marker/lock oluşturur, hostname'i inventory değerine ayarlar, gerekli
paketleri (özellikle `sudo`, Docker, UFW ve observability araçları) kurar, deploy user/home/authorized
keys ile one-time SSH confirmation helper/challenge'ı üretir. **Bu durakta** sudoers policy,
deploy-user Docker membership, root/password/forwarding SSH ayarları, fail2ban/UFW/Docker firewall,
daemon ayarı ve baseline timer henüz uygulanmaz. Mevcut ayrıcalıklı oturum açıkken farklı
terminalde, TTY ayrılmış public-key oturumuyla betiğin verdiği confirmation komutu çalıştırılır:

```bash
ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/absolute/owner-only/path/neryth-candidate-known_hosts -p <inventory-ssh-port> -t <deploy-user>@<candidate-ip> \
  /usr/local/sbin/neryth-confirm-ssh-access
```

Helper yalnız bağlantının kaynak IP’si inventory’deki `sshAllowedCidrs` ağlarından birine giriyorsa
ve oturum inventory’deki hedef `sshPort` üzerinden açılmışsa kanıt üretir; local IP/port da receipt’e
bağlanır. Inventory SHA/challenge ve aynı 30 dakikadaki exact başarılı `sshd` journal kaydı
görüldükten ve ikinci action-time onay alındıktan sonra:

```bash
sudo /root/neryth-bootstrap/scripts/bootstrap-host.sh --apply --confirm-ssh-access \
  --inventory /etc/neryth/host-bootstrap.inventory.json
```

İkinci apply önce root-owned `0440` NOPASSWD sudoers policy'yi `visudo -cf` ve deploy user altında
`sudo -n true` ile doğrular; Docker üyeliği zaten root-equivalent olduğundan bu ayrı privileged path,
root SSH kapatılmadan önce zorunludur. Ardından Docker üyeliği, SSH sertleştirmesi ve diğer host
mutasyonları uygulanır. SSH read-back'te `DisableForwarding yes` ile TCP/agent/X11/tunnel forwarding
ve gateway ports kapalı olmalıdır. `APPLY_OK`, deploy user `sudo -n true` ve yeni SSH oturumu
doğrulanmadan mevcut root oturumu kapatılmaz. Dış ağdan scan yapılır: yalnız izinli SSH kaynağı ile
80/443 görünür; DB/Redis/worker portu görünmez. Docker `DOCKER-USER`, UFW, unattended upgrades,
time sync, journal ve timer’lar read-back edilir.

SSH sertleştirmesi sonrası aynı pinned host key ile deploy-user path read-back'i yapılır; farklı
fingerprint, missing known_hosts veya StrictHostKeyChecking hatası NO-GO'dur:

```bash
ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/absolute/owner-only/path/neryth-candidate-known_hosts -p <inventory-ssh-port> <deploy-user>@<candidate-ip> \
  'sudo -n true && /usr/local/sbin/neryth-host-baseline'
```

Deploy komutu inherited `DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG` veya `COMPOSE_*` ile
çalıştırılmaz; script bunları fail-closed reddeder ve Compose project adını checkout’tan kanonik üretir.

## 5. Production env doğrulama

`.env.production.example` yeni owner-only `.env` için checklist’tir. Gerçek değer yazarken:

```bash
install -m 600 /dev/null .env
```

Editör/parola kasası kullanılır; shell `export SECRET=...`, CLI `--password ...` veya chat kullanılmaz.

Zorunlu release değerleri:

- `CUTOVER_WRITE_MODE=blocked`;
- kaynakta `CUTOVER_CONTROL_PLANE_COMMISSIONING=false`; yalnız restore edilmiş hedefte blocked gözlem
  süresince admin login/passkey/recovery kanıtı için geçici olarak `true`;
- `STORAGE_PROVIDER=local`, `LOCAL_STORAGE_PRODUCTION_ENABLED=true` ve shared `UPLOAD_DIR=/app/uploads`;
- `BACKUP_OFFSITE_MODE=owner-mac-pull`; encryption/signing fingerprint’leri pinned;
- PostgreSQL WAL archive parametreleri;
- Gmail SMTP sender, reply-to ve envelope-from; her iki SendGrid enable flag’i `false`;
- AI/OpenAI enabled, exact model/dimension/budget ayarları ve provider-side auto-reload disabled;
- `ALERT_EMAIL_TO=support.neryth@gmail.com`;
- `ALERT_EMAIL_REQUIRED=true`, `SENTRY_PROBE_REQUIRED=true`,
  `INDEPENDENT_UPTIME_REQUIRED=true`;
- pinned `PITR_POSTGRES_IMAGE` ve `PITR_APP_IMAGE` digest’leri.

Env izinleri, boş required alanlar ve credential reuse check edilir; içerik loglanmaz.

Local application storage için volume identity, owner-only local-migration receipt, capacity hard
limit ve backend/worker’ın aynı exact volume’u mount ettiği read-only doğrulanır. Fresh encrypted
backup bu volume’u içermeli; owner-Mac verifier manifest, detached signature ve iki ciphertext hash’ini
exact set id + release SHA ile kabul etmelidir. Bu kanıt yoksa ilk deploy ve DNS değişimi **NO-GO**dur.

Compatibility note: `verify-app-storage.sh --dry-run` ve `verify-app-storage.sh --verify` yalnız ayrıca
onaylanmış historical S3/B2 application-storage yolu içindir; aktif zero-cost pilotta çalıştırılmaz ve
GO şartı değildir.

Schedule installer hem dry-run hem apply sırasında canlı commissioning kanıtlarını tüketir. Mevcut WAL
ve PITR job’ları B2-bound olduğundan `owner-mac-pull` ile schedule apply çalıştırılmaz; external/source
gap kapatılmadan deploy/cutover GO verilmez. Komut sırası Bölüm 10'dadır.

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

## 7. İlk platform admin — yalnız greenfield prova/kurulum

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

Gerçek server switch sırasında bu komut **final kaynak DB restore edilmeden önce çalıştırılmaz**.
Kaynak DB’deki platform admin/passkey/recovery kayıtları restore ile korunur. Restore sonrasında
control plane gerçekten boşsa bu beklenmeyen durum NO-GO’dur; yeni admin üretmek yerine kaynak
checkpoint/backup araştırılır. CLI yalnız greenfield prova veya ayrıca onaylanmış yeni kurulum içindir.

## 8. Backup, WAL ve PITR commissioning

Owner-Mac aktif politikada yalnız logical backup/pull akışı kullanılabilir:

```bash
./scripts/backup.sh
```

B2 compatibility yolu ayrıca onaylanmışsa sağlayıcıya dokunmayan dry-run’lar şunlardır; bunlar aktif
owner-Mac politikasının başarılı commissioning adımları değildir:

```bash
BACKUP_OFFSITE_MODE=b2 ./scripts/wal-archive.sh --archive --dry-run
BACKUP_OFFSITE_MODE=b2 ./scripts/pitr-base-backup.sh --dry-run
./scripts/wal-archive.sh --status
```

> **NEEDS_CONTEXT — owner-Mac WAL + PITR:** Mevcut `wal-archive.sh --archive` ve
> `pitr-base-backup.sh` yalnız `b2` kipini destekler, rclone/B2’ye bağlıdır ve `owner-mac-pull` kipinde
> 78 ile çıkar (`PITR provider backup is disabled unless BACKUP_OFFSITE_MODE=b2`). Owner-Mac için
> reviewed encrypted WAL/base pull, exact identity binding, retention ve signed acknowledgement zinciri
> yoktur. Source-capture preflight WAL eksikliğini approval/freeze öncesi fail-closed yakalar; physical
> PITR base/drill kanıtı da üretilemez. B2/rclone’a sessiz fallback yasaktır. Bu external/source gap
> tasarlanıp uygulanmadan owner-Mac cutover is NO-GO.

`backup.sh` owner-Mac kipinde yalnız pending signed/encrypted set yayınlar. Owner Mac’te
`pull-encrypted-backup.sh` exact seti çeker, signature/hash/decrypt kontrollerini tamamlar ve server’daki
version 2 marker’ı `offsite_provider=owner-mac-encrypted-pull` olarak acknowledge eder. Server’da
`describe-backup-for-pull.sh` aynı exact local seti yeniden doğrulamadan commissioning tamamlanmaz.

Logical backup marker’ı owner-only ve fresh olmalıdır:

```bash
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/last-backup.json"
```

B2 compatibility yolunda, ayrıca onaylandıktan sonra `last-wal-archive.json` ve `last-pitr-base.json`
marker’ları incelenebilir ve seçilen signed base set ile disposable drill çalıştırılabilir. Owner-Mac
kipinde bunların varlığı/green olması iddia edilmez:

```bash
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/last-wal-archive.json"
jq . "${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/last-pitr-base.json"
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

Her login denemesi ayrı ve henüz kullanılmamış bir Turnstile token’ı tüketir. Gerçek tarayıcıdan
faz başlamadan hemen önce üretilen token’lar, her satırda tek token olacak şekilde mutlak yoldaki
owner-only (`0600`) dosyaya yazılır; dosya yolu `COMMISSION_TURNSTILE_TOKENS_FILE` ile verilir.
`COMMISSION_TURNSTILE_TOKEN` canlı modda özellikle reddedilir. Gerekli asgari token sayısı provision
için 1, activate için 3, reset için 2’dir; token’lar tek kullanımlık ve kısa ömürlü olduğundan fazlar
arasında aynı dosya tekrar kullanılmaz.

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

Reset token gerçek Gmail inbox’tan kasaya alındıktan; Gmail SMTP delivery sonucu ve SPF/DKIM/DMARC
header’ları incelendikten sonra manual assertion env değerlerinin tümü
`pass` ve `COMMISSION_REQUIRE_MANUAL_ASSERTIONS=true` olacak şekilde:

```bash
node scripts/commission-identity-email.mjs \
  --mode live --phase reset \
  --output reports/commission-identity-email-reset.json
```

Evidence yalnız SHA, event hash, status/süre ve redacted domain içerir. Token, parola, bearer header,
CSRF değeri ve tam email görürsen kanıt geçersizdir ve ilgili secret döndürülür.
Canlı `reset` fazı manual flag eksikse veya tek bir assertion bile `pass` değilse ağ isteği yapmadan
durur; pending sonuçla başarılı final evidence üretmez.

## 10. Monitor ve alarm testi

```bash
./scripts/monitor.sh
```

Release SHA/image, container, API/SPA, DB/Redis/worker, disk/memory/TLS, queue lag, Gmail SMTP delivery,
backup/WAL, Sentry ve independent heartbeat green olmalıdır. Ardından kontrollü tek check bozulur;
monitor non-zero çıkmalı ve `ALERT_EMAIL_TO` gerçek kanalına alarm ulaşmalıdır. Check eski haline getirilip
monitor tekrar green çalıştırılır. Secret URL/loglanmaz.

Aynı arıza imzası (kırmızı denetimlerin sayısız adları) için alarm postası en çok `ALERT_REPEAT_INTERVAL_SECONDS`
(varsayılan 21600 = 6 saat) aralıkla gider; kırmızılar kümesi değişince hemen gider; tüm denetimler yeşile dönünce
durum (`$STATE_DIR/last-failure-alert`) silinir. Alarm testini 6 saat içinde aynı arızayla tekrarlayacaksan önce bu
dosyayı sil. Bastırılan koşu günlüğe `Alert delivery: same failure signature ...` satırı yazar; çıkış kodu değişmez.

Gerçek inbox/on-call teslim kaydının içeriği repo dışında owner kasasında tutulur. Yalnız receipt
SHA-256 değeri exact release'e bağlanır; önce dry-run, sonra action-time onayla marker yazılır:

```bash
./scripts/record-monitor-alert-evidence.sh --dry-run \
  --expected-sha <full-40hex> --receipt-sha256 <receipt-sha256>
./scripts/record-monitor-alert-evidence.sh --apply \
  --expected-sha <full-40hex> --receipt-sha256 <receipt-sha256> \
  --approval CONFIRM_MONITOR_ALERT_DELIVERED
```

Bu kanıtlar green olduktan ve host mutation onayı alındıktan sonra schedule’lar etkinleştirilir:

```bash
sudo ./scripts/install-production-schedules.sh --dry-run \
  --project-dir /home/nerythdeploy/neryth --run-as nerythdeploy \
  --state-dir /home/nerythdeploy/.local/state/neryth
sudo ./scripts/install-production-schedules.sh --apply \
  --project-dir /home/nerythdeploy/neryth --run-as nerythdeploy \
  --state-dir /home/nerythdeploy/.local/state/neryth
systemctl list-timers 'neryth-*'
```

B2 compatibility commissioning tamamlandığında monitor 5 dakikada, WAL saatte, logical backup gecelik
ve physical PITR base haftalık çalışır. Owner-Mac kipinde WAL/PITR timer’ları release evidence olarak
etkinleştirilmez; yalnız logical backup timer’ı yeterli recovery chain sayılmaz. Next/last run ve ilk
servis çıktıları `journalctl -u <unit>` ile read-back edilir.

## 10.1 Dış aday 100 VU / 30 dakika gate

Bu gate, beş dakikalık `07-release-100vu.js` yerel backend/DB regresyon zarfının yerine geçmez; onu
tamamlayan pre-DNS dış-origin soak’tır. Owner-only (`0600`) manifest şu exact alanları içerir:

- release SHA; `https://app.neryth.com`, aday IP ve pinned `neryth-candidate` SSH alias’ı;
- canonical repo/state yolları ve backend/worker/frontend `sha256:<64hex>` runtime image ID’leri;
- immutable workload: 100 VU, 1.800 saniye, `/` + `/login`, tek VU’dan her 10 iterasyonda DB
  readiness;
- taze VIEWER token’larıyla foreign-tenant work-order ID, same-tenant foreign-facility work-order ID
  ve VIEWER RBAC probe’u. Token ve resource sample ayrıntıları receipt’e yazılmaz.

Önce local/SSH target sözleşmesi:

```bash
./scripts/run-server-switch-candidate-gate.sh --dry-run \
  --expected-sha <full-40hex> \
  --manifest /absolute/private/candidate-manifest.json \
  --result-dir /absolute/private/candidate-evidence
```

Load testi dış sistem trafiğidir. Tam bu SHA için action-time owner onayı
`RUN_SERVER_SWITCH_CANDIDATE_LOAD:<full-40hex>` güvenli secret injection ile verildikten sonra aynı
komut `--apply` ile çalıştırılır. `RELEASE_EVIDENCE_SIGNING_FINGERPRINT` tam 40-hex pinned private-key
fingerprint’idir. Runner Host override kullanır, strict SSH ile 15 saniyede bir target resource sample
alır, threshold ihlalinde non-zero çıkar ve receipt’i detached GPG imzasıyla hemen read-back eder.

DNS onayından hemen önce fresh receipt tekrar tüketilir:

```bash
./scripts/verify-server-switch-candidate-receipt.sh \
  --expected-sha <full-40hex> \
  --target-ip <candidate-ip> \
  --receipt /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json \
  --signature /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json.asc
```

Receipt 24 saatten eskiyse; p95 `>=400 ms`; hata `>=%0,5`; herhangi bir 429/drop/hostile failure;
CPU load/core `>=0,85`; host memory `>=%85`; disk/container sınırı ihlali; SHA/IP/image veya imza
fingerprint uyuşmazlığı varsa DNS değişimi **NO-GO**dur.

## 11. T-24 saat freeze

- Release SHA ve image digest dondurulur.
- Eski/yeni origin health green; exact recovery chain green. Owner-Mac WAL/PITR gap’i sürdüğü sürece
  bu madde başarısızdır ve freeze/cutover **NO-GO**dur.
- Cloudflare read-only preflight tekrar edilir.
- Open incident, stale backup/WAL veya queue backlog yok.
- GO authority ve pre/post-write rollback kararı imzalanır.
- `CUTOVER_WRITE_MODE=blocked` test edilir.
- Signed dış-aday receipt exact SHA/IP/image ID’leriyle tekrar doğrulanır.

## 12. Pazar 02:00–04:00 cutover

### 01:45

Önce **eski/source origin** exact release üzerinde yazmaya kapatılır; yeni/target zaten blocked’dur:

```bash
./scripts/set-cutover-write-mode.sh --dry-run \
  --mode blocked --expected-sha <full-40hex>

# Dry-run çıktısı owner tarafından o anda onaylandıktan sonra:
./scripts/set-cutover-write-mode.sh --apply \
  --mode blocked --expected-sha <full-40hex> \
  --approval-token <fresh-64hex-token>
```

Komut iki hostta ayrı çalıştırılır. Kaynakta `CUTOVER_CONTROL_PLANE_COMMISSIONING=false` kalır;
hedefte admin commissioning gerekiyorsa ayrı onayla yalnız exact admin login/session step-up/passkey/
recovery allowlist’i için `true` yapılır ve gözlem biter bitmez tekrar `false` read-back edilir. Eski
origin’in POST/PUT/PATCH/DELETE ve provider callback’lerinde canonical 503 döndürdüğü dışarıdan
kanıtlanır; old backend read-only kalır, worker yeni iş tüketmez.
Eski origin hâlâ tek source of truth’tür ancak bu andan itibaren iki DB de write kabul etmez.

Blocked→enabled geçişinde script deploy lock’unu paylaşır, backend/worker’ı release manifestindeki
immutable image ID’leriyle recreate eder ve önce Caddy public edge’i fence eder. Backend postcheckleri
tamamlanmadan worker başlamaz; enabled worker start anı geri döndürülemez write boundary’sidir. Worker
green ve runtime identity exact olmadan Caddy yeniden açılmaz. Bu sınırdan sonraki hata otomatik
rollback değil, public edge kapalı tutularak forward-fix gerektirir.

Eski/source hostta önce provider-safe dry-run, ayrı action-time onayından sonra final capture:

```bash
./scripts/server-switch-db-transfer.sh \
  --capture-source --expected-sha <full-40hex>

# Dry-run sonunda basılan exact token, yeniden yazılmadan action-time onay olarak verilir:
# capture-source:<full-40hex>:<preflight-input-sha256>
# Yetkili secret injection, SERVER_SWITCH_DB_TRANSFER_APPROVAL değerini yalnız bu proses için sağlar.
./scripts/server-switch-db-transfer.sh \
  --capture-source --expected-sha <full-40hex> --apply
```

Dry-run; owner-only env/state, exact SHA/image digest, runtime write-block, identity şeması, signer/WAL,
`b2` kipinde mevcut read-only B2 policy/key-scope sınırını; `owner-mac-pull` kipinde ise provider/rclone
çağırmadan exact local signed/encrypted set verifier'ını, ayrıca storage config ve protected-media dry-run'ı
çalıştırır. Owner-Mac WAL commit ve physical PITR recovery sözleşmesi henüz olmadığı için owner-Mac
source-capture bu preflight'ta
**NEEDS_CONTEXT** olarak approval/freeze öncesi durur; aşağıdaki acknowledgement akışı bu blokaj
giderilene kadar çalıştırılamaz. Apply aynı girdileri approval sonrasında ilk mutation'dan hemen önce yeniden doğrular. Eski
hosttaki legacy manual/photo dosyalarını reviewed application storage’a (pilot: shared local uploads
volume) idempotent biçimde taşır ve source
plaintext’i silmez. Backend/worker stopped ve app DB session sayısı sıfırken tek owner transaction içinde
tüm tenant kullanıcı/admin access epoch’larını yükseltir; refresh token ve admin session’ları revoke,
device session’ları inactive yapar. Ardından final `predeploy` signed/off-site backup ile WAL commitini
alır. Owner-Mac kipinde exact yeni set id + manifest SHA + source SHA için version 2
`owner-mac-encrypted-pull` acknowledgement’ını en fazla 180 × 5 saniye bekler; timeout veya
malformed/replaced marker writer’ları stopped/blocked bırakır ve checkpoint üretmez. Kabulden hemen önce
local manifest/signature/ciphertext verifier’ı backup lock altında yeniden çalışır. B2 kipinde mevcut
provider preflight ve immediate committed marker davranışı değişmez. Bütün kritik satır sayıları ile
PostgreSQL insert/update/delete sayaçlarının backup boyunca sabit
kaldığını kanıtlar. Owner-only signed checkpoint yalnız bounded sayaçları ve identity epoch hash’ini
içerir; token, credential veya kişisel veri içermez. Checkpoint JSON + `.asc` dosyası güvenli yönetim
kanalıyla target hosta aktarılır; eski host blocked kalır.

Yeni/target hostta restore dry-run yapılır. Signed checkpoint, exact restore-set availability ve boş hedef
read-only doğrulandıktan sonra dry-run’ın bastığı
`restore-target:<full-40hex>:<predeploy-set-id>:<preflight-input-sha256>` token’ı ayrı onayla secret
injection üzerinden aynen verilir; ardından destructive restore uygulanır:

```bash
./scripts/server-switch-db-transfer.sh \
  --restore-target --expected-sha <full-40hex> \
  --checkpoint /home/nerythdeploy/.local/state/neryth/server-switch-source-<set-id>.json

# Yetkili secret injection, dry-run çıktısındaki exact token’ı yalnız bu proses için sağlar.
./scripts/server-switch-db-transfer.sh \
  --restore-target --expected-sha <full-40hex> \
  --checkpoint /home/nerythdeploy/.local/state/neryth/server-switch-source-<set-id>.json \
  --apply
```

Target restore yalnız tüm public domain tabloları, uploads volume'u ve Redis'i boş olan blocked hedefte
çalışır. Checkpoint imzası ile backup manifest hash'i eşleşmeden decrypt/restore etmez;
owner-Mac kipinde approval sonrası ve writer stop öncesi exact local seti tekrar doğrular; set kaybolursa
provider/B2 fallback yapmadan çıkar.
backend/worker'ı durdurur, `pg_restore`, Prisma migration,
legacy manual/photo object-storage migration ve source↔target count karşılaştırmasını tamamlar.
Eski access epoch’larının geçersiz olduğunu ve aktif refresh/device/admin session sayısının sıfır
kaldığını signed source proof’una karşı yeniden doğrular. Readiness green olduğunda signed target
evidence üretir; write mode yine blocked kalır. Restore
başladıktan sonraki herhangi bir hata cleanup trap’iyle backend/worker’ı yeniden durdurur; target
stopped/blocked kalır ve DNS değişmez. Plaintext legacy upload kopyası bu adımda silinmez.

### 02:00

Signed target restore evidence ve source checkpoint birlikte GO almadan bu faz başlamaz. Owner’ın
Cloudflare mutation onayından hemen önce `verify-server-switch-candidate-receipt.sh` fresh PASS
vermelidir. Bundan sonra origin exact yeni IP’ye çevrilir. Cache purge yalnız
scope’u doğrulanmış token ve gereken URL/zone için yapılır. Farklı ağlardan DNS, certificate,
landing, SPA, API ve blocked-write kontrol edilir.

### 02:00–03:00

Tam 60 dakika yeni sistem blocked kalır. Monitor sürekli green; iki tenant isolation smoke, login,
read/session, signed webhook retry ve queue observation tamamlanır. Kritik hata varsa yeni sistem
blocked bırakılır ve DNS eski origin’e çevrilir.

### 03:00

Tüm GO kayıtlarından sonra:

```bash
./scripts/set-cutover-write-mode.sh --dry-run \
  --mode enabled --expected-sha <full-40hex>

# Dry-run çıktısı ve rollback boundary owner tarafından o anda onaylandıktan sonra:
./scripts/set-cutover-write-mode.sh --apply \
  --mode enabled --expected-sha <full-40hex> \
  --approval-token <fresh-64hex-token>
```

İlk kontrollü write tenant A test work order’dır. Tenant B erişimi reddedilir. Bu ilk başarılı write
post-write rollback sınırını başlatır ve timestamp incident belgesine yazılır.

### 03:00–04:00

Invitation/mail feedback, forgot/reset/change password, work order, photo/manual/RAG, scheduler ve
queue drain doğrulanır. Error rate/p95, DB connections/locks, disk/memory gözlenir.

## 13. Rollback komut disiplini

### İlk write öncesi

Yeni sistem blocked kalır; Cloudflare eski origin’e alınır. Eski origin’in checkpoint sonrası hiç
write almadığı ve yeni origin’de hiç write açılmadığı kanıtlandıktan sonra eski hostta
`set-cutover-write-mode.sh --dry-run --mode enabled --expected-sha <full-40hex>` çalıştırılır; fresh
64-hex token için ayrıca action-time onay alındıktan sonra aynı komut `--apply --approval-token` ile
çalıştırılır;
dışarıdan eski health/write doğrulanır. Yeni state/loglar korunur. İki host aynı anda enabled olamaz.

### İlk write sonrası

DNS-only rollback **çalıştırılmaz**. Incident commander şu kararlardan birini seçer:

- exact image üzerinde forward-fix;
- migration/write etkisi analiz edilmiş image rollback;
- yalnız ayrıca onaylanmış B2 recovery chain’i varsa signed backup/WAL ile PITR;
- owner onaylı kayıt envanteri + veri uzlaştırma.

Hiçbiri otomatik değildir. Production restore veya veri mutation’ından hemen önce ayrıca açık onay
alınır.

## 14. 24–72 saat observation ve DataHost retirement

Eski DataHost uygulaması kapalı/read-only, altyapısı ayakta tutulur. Owner-Mac WAL/PITR external/source
gap’i kapatılmadan yeni Hostinger’da write açılmaz. Gap ayrı review/GO ile kapatıldıktan sonra en az 24
saat, risk/traffic gerektiriyorsa 72 saate kadar monitor, backup/WAL/PITR freshness, Gmail delivery,
AI budget/quality, queue ve resource trendleri gözlenip imzalanır. Bu pencerede yeni Hostinger’dan fresh
exact-SHA encrypted recovery chain üretilir, owner Mac’e çekilir ve disposable PITR/decrypt/restore kanıtı
PASS verir. Bu yeni-host recovery proof ile post-write observation birlikte PASS olmadan DataHost
aboneliği iptal edilmez, sunucusu kapatılmaz ve credential/file silinmez.

Retirement onayı sonrası:

- eski provider credential’ları revoke/rotate;
- DataHost compute kapatma/iptal;
- bilinen credential backup dosyalarının hedefi read-only çözülüp güvenli kaldırma;
- commissioning test hesaplarını deactivate;
- envanter, on-call ve recovery runbook’unu güncelleme.

Silinen her materyal, kapsamı ve recovery durumu incident kaydına yazılır.
