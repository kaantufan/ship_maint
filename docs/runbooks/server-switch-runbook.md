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
- App B2 bucket ve backup B2 bucket isimleri farklı.
- App ve backup application key kimlikleri farklı.
- Backup policy: private, SSE-B2 AES256, Object Lock, lifecycle ve exact capability allowlist.
- SMTP ve invitation SendGrid API key farklı.
- SPF/DKIM/DMARC kayıtları authoritative DNS üzerinden read-only doğrulanmış.
- Sentry DSN ve oluşturulmuş Cron monitor slug’ı ile independent uptime heartbeat URL’si kasada.

İlk Hostinger/Cloudflare/B2/SendGrid/Sentry değişikliğinden hemen önce owner onayı alınır.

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
- `STORAGE_PROVIDER=s3` ve private app bucket;
- ayrı immutable `B2_BUCKET` recovery yapılandırması;
- PostgreSQL WAL archive parametreleri;
- SMTP/SendGrid sender, reply-to, envelope-from, webhook/correlation rotation;
- `ALERT_EMAIL_TO=support.neryth@gmail.com`;
- `ALERT_EMAIL_REQUIRED=true`, `SENTRY_CRON_MONITOR_REQUIRED=true`,
  `SENTRY_CRON_MONITOR_SLUG=<created-monitor-slug>`,
  `INDEPENDENT_UPTIME_REQUIRED=true`;
- pinned `PITR_POSTGRES_IMAGE` ve `PITR_APP_IMAGE` digest’leri.

Env izinleri, boş required alanlar ve credential reuse check edilir; içerik loglanmaz.

App bucket sözleşmesini önce yerel, sonra sağlayıcıdan salt-okunur doğrula. İkinci komut nesne
oluşturmaz/silmez; yalnız authorize, exact bucket policy read-back ve endpoint HEAD çağrıları yapar:

```bash
./scripts/verify-app-storage.sh --dry-run \
  --expected-sha <full-40hex> \
  --env-file /home/nerythdeploy/neryth/.env

./scripts/verify-app-storage.sh --verify \
  --expected-sha <full-40hex> \
  --env-file /home/nerythdeploy/neryth/.env \
  --evidence /home/nerythdeploy/.local/state/neryth/app-storage-<full-40hex>.json
```

Evidence `result=PASS`, exact release SHA, `private=true`, `sse=SSE-B2/AES256` ve exact
capability allowlist içermelidir. Dosyada bucket/key adı yerine SHA-256 kimlikleri bulunur. Bu
makbuz yoksa protected-media migrasyonu, ilk deploy ve DNS değişimi **NO-GO**dur.

Schedule installer hem dry-run hem apply sırasında canlı commissioning kanıtlarını tüketir; bu nedenle
deploy, ilk backup/WAL/PITR, heartbeat ve alarm teslim kanıtı oluşmadan çalıştırılmaz. Komut sırası
Bölüm 10'dadır.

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

### 6.1 Mevcut server-switch targetını pre-DNS exact SHA'ya hazırlama

Boş-host bootstrap bir daha çalıştırılmaz. Yeni release commit'i push edildikten ve yerel kapılar exact
SHA için green olduktan sonra mevcut blocked target yalnız özel hazırlık kipiyle güncellenir. Dört timer
`loaded + enabled + inactive`, dört service `inactive`; backend/worker exact `blocked` ve
`commissioning=false`; Neryth legacy cron'u yok; monitor, shared backup/PITR ve WAL lock dosyaları
owner-only `0600` regular/non-symlink/nlink=1 olmalıdır. İlgisiz kullanıcı cron'ları silinmez.

Gerçek kullanıcı verisi bulunmadığı owner tarafından ayrıca onaylanmış bu target için backup-skip
onayı exact SHA'ya bağlanır. İki onay process environment'ta yalnız bu proses için verilir:

```bash
export SERVER_SWITCH_ACTION_APPROVAL="PREPARE_SERVER_SWITCH_TARGET:<full-40hex>"
export SERVER_SWITCH_NO_REAL_DATA_APPROVAL="CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:<full-40hex>"
./scripts/deploy.sh --prepare-server-switch-target \
  --branch <release-branch> --expected-sha <full-40hex> --skip-backup
unset SERVER_SWITCH_ACTION_APPROVAL SERVER_SWITCH_NO_REAL_DATA_APPROVAL
```

Bu kip provider backup, public monitor, Cloudflare purge ve schedule reconcile çalıştırmaz; yalnız local
health ve pinned image read-back yapar. Üç schedule lock'u app mutationından önce exclusive tutulur;
release-image manifesti, deployed-SHA marker'ı ve postcheck tamamlanmadan bırakılmaz. Rakip timer/lock,
bozuk lock metadata'sı, barrier drift'i veya health hatasında eski marker/image kanıtı korunur ve deploy
non-zero biter. Başarı sonunda timer/service durumu değişmeden kalır; schedule aktivasyonu restore
sonrasındaki kontrollü adımdır.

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

Targetta source restore'dan kalmış flat v1 WAL cache varsa, `.env` içindeki
`WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT` source backup signer'ın exact 40/64 karakter public-key
fingerprint'ine pinlenir; bu değer target `BACKUP_SIGNING_FINGERPRINT` ile aynı olamaz. Source signer
secret key'i targeta yüklenmez. Değer boşken source-signed tek bir triplet görülmesi veya iki pinle de
eşleşmeyen signer tüm koşuyu provider write öncesinde fail-closed durdurur.

`wal-archive.sh`, flat v1 cache'i upload öncesi tamamen sınıflandırır:

- target-signed setin exact plaintext'i spool'dan veya GPG decrypt ile doğrulanabiliyorsa, current
  PostgreSQL `system_identifier` namespace'inde yeniden encrypt/sign edilerek v2 commit edilir;
- target decrypt key artık yoksa, flat B2 cipher/manifest/signature üçlüsü owner-only temp alana
  read-back edilir; pinned target signer, strict v1 schema/path/hash/bytes ve local-vs-remote exact
  byte/hash eşleşmesi kanıtlanırsa zaten immutable commit edilmiş sayılır ve target v2'ye yüklenmez;
- source-signed set yalnız ayrı source public-key pin, strict v1 manifest ve cipher hash/bytes ile
  doğrulanır; current target namespace'ine hiçbir zaman yüklenmez.

Partial/orphan/symlink, unknown signer, tamper, remote missing/drift/collision veya plaintext-source
uyuşmazlığı provider write öncesi NO-GO'dur. Bütün current-target v2 batch başarıyla commit edilmeden
hiçbir flat set taşınmaz. Başarı sonrası recoverable owner-only dizinler şunlardır:
`legacy-v1-quarantine/<target-system-id>/`,
`legacy-v1-target-committed-quarantine/<target-signer-fingerprint>/` ve
`legacy-v1-source-quarantine/<source-signer-fingerprint>/`. Bu dizinler otomatik silinmez.
İlk rename öncesinde owner-only
`backups/wal/.legacy-v1-quarantine-journal.json` atomik oluşturulur ve her artifact'in exact
category/destination/hash/byte sözleşmesini taşır. Signal veya process kaybı üçlü taşımanın ortasında
olursa sonraki `--archive` koşusu lock'u aldıktan sonra, hiçbir provider erişimi veya yeni cache
sınıflandırması yapmadan journal'ı tamamlar. Artifact iki konumda birden yalnız iki kopya da journal
digest'iyle ve byte-for-byte birbiriyle aynıysa güvenli şekilde tekilleştirilir; missing/drift,
malformed/unsafe journal, traversal, symlink, wrong owner/mode veya farklı filesystem NO-GO'dur.
Journal elle taşınmaz, düzenlenmez ya da silinmez.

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
  --end-wal TTTTTTTTLLLLLLLLSSSSSSSS \
  --wal-layout cluster-v2 \
  --evidence reports/pitr-drill-YYYYMMDD.json
```

`cluster-v2`, signed base receipt içindeki `control.system_identifier` ile hem WAL manifest hem
ciphertext yollarını aynı PostgreSQL cluster namespace'ine bağlar ve yeni setler için zorunlu
düzendir. Eski flat WAL arşivleri yalnız geçmişte üretilmiş signed version-1 base receipt ile,
aynı pinned signer altında ve açıkça `--wal-layout legacy-v1` seçilerek restore edilebilir.
`cluster-v2` hiçbir zaman flat v1 düzene otomatik fallback yapmaz; yeni target kanıtında
`legacy-v1` kullanılmaz.

`--end-wal`, hedef transaction sonrasında `wal-archive.sh --archive` ile imzalı olarak commit edilen
`last-wal-archive.json.segment` değeridir; upload zamanı recovery sınırı olarak kullanılmaz. Evidence
`status=passed`, signature/hash/vector/migration/data/application checks green ve süre
14.400 saniyenin altında olmalıdır.

## 9. Kimlik ve mail commissioning

Secret/token değerleri yalnız process environment veya güvenli secret injection ile sağlanır.
Komut history’ye inline assignment yazılmaz.

Pre-DNS canlı commissioning için `commission-identity-email.mjs` doğrudan çağrılmaz; aksi halde
`https://app.neryth.com` henüz eski origin'e gider. Her faz aşağıdaki canonical wrapper ile ayrı
çalıştırılır. `RELEASE_SHA`, `CANDIDATE_MANIFEST`, `CANDIDATE_RESULT_DIR` ve
`RECOVERY_KEY_REVOCATION_RECEIPT` owner-only operasyon ortamında önceden tanımlanır;
`NERYTH_CANDIDATE_SOURCE_CIDR`, fresh `NERYTH_CANDIDATE_ORIGIN_ATTESTATION`, phase-specific
`COMMISSION_*` değerleri ve Turnstile dosyası da yalnız process environment üzerinden verilir.
Public live script, exact manifest/SHA/attestation üçlüsü olmadan ağ isteği yapmaz.

Her login denemesi ayrı ve henüz kullanılmamış bir Turnstile token’ı tüketir. Gerçek tarayıcıdan
faz başlamadan hemen önce üretilen token’lar, her satırda tek token olacak şekilde mutlak yoldaki
owner-only (`0600`) dosyaya yazılır; dosya yolu `COMMISSION_TURNSTILE_TOKENS_FILE` ile verilir.
`COMMISSION_TURNSTILE_TOKEN` canlı modda özellikle reddedilir. Gerekli asgari token sayısı provision
için 1, activate için 3, reset için 2’dir; token’lar tek kullanımlık ve kısa ömürlü olduğundan fazlar
arasında aynı dosya tekrar kullanılmaz.

Wrapper, `provision` ve `activate` HTTP kanıtı tamamlandıktan sonra normal pg-boss/BullMQ tüketicilerini
başlatmadan yalnız exact tenant, recipient, event ve güncel one-time intent ile eşleşen tek EMAIL outbox
satırını atomik olarak claim edip gönderir. Dispatch canonical deploy lock'u altında exact SHA ve
backend/worker/frontend image manifesti iki kez doğrulandıktan sonra çalışır; password-reset SMTP sink'i
provider state'i son kez transaction içinde kilitleyip kontrol eder. `reset` fazında dispatch yapılmaz ve
`not-required` receipt üretilir. Her fazın owner-only `0600`
`commission-outbox-dispatch-<phase>-<sha>.json` receipt'i PII içermez; SHA-256 digest'i fazın imzalı origin
revocation evidence'ına bağlanır. Dispatch, provider reset/read-back veya geçici input cleanup kanıtı
başarısızsa faz PASS olamaz ve normal mail worker'ı açılarak bypass edilemez.

### Faz 1 — provision

```bash
export SERVER_SWITCH_ACTION_APPROVAL="RUN_SERVER_SWITCH_COMMISSIONING:${RELEASE_SHA}:provision"
./scripts/run-server-switch-candidate-gate.sh --apply \
  --expected-sha "$RELEASE_SHA" --manifest "$CANDIDATE_MANIFEST" \
  --result-dir "$CANDIDATE_RESULT_DIR" \
  --recovery-key-revocation-receipt "$RECOVERY_KEY_REVOCATION_RECEIPT" \
  --commission-only --commission-identity-email-phase provision
unset SERVER_SWITCH_ACTION_APPROVAL
```

Bu faz admin login, `/register` 403, legacy personnel create 400, tenant-access create/view ve unknown
forgot-password anti-enumeration kontrolünü yapar. Invitation gerçek inbox’ta alınınca token kasaya
alınır; kanıt dosyasına yazılmaz.

### Faz 2 — activate

```bash
export SERVER_SWITCH_ACTION_APPROVAL="RUN_SERVER_SWITCH_COMMISSIONING:${RELEASE_SHA}:activate"
./scripts/run-server-switch-candidate-gate.sh --apply \
  --expected-sha "$RELEASE_SHA" --manifest "$CANDIDATE_MANIFEST" \
  --result-dir "$CANDIDATE_RESULT_DIR" \
  --recovery-key-revocation-receipt "$RECOVERY_KEY_REVOCATION_RECEIPT" \
  --commission-only --commission-identity-email-phase activate
unset SERVER_SWITCH_ACTION_APPROVAL
```

Verification consume/replay, ilk parola, member login, wrong-current, reuse, change, eski parola
reddi ve reset mail dispatch kontrol edilir.

### Faz 3 — reset ve final manual gate

Reset token gerçek inbox’tan kasaya alındıktan; provider panelinde delivered/deferred/bounce/complaint
testleri ve SPF/DKIM/DMARC header’ları incelendikten sonra manual assertion env değerlerinin tümü
`pass` ve `COMMISSION_REQUIRE_MANUAL_ASSERTIONS=true` olacak şekilde:

```bash
export SERVER_SWITCH_ACTION_APPROVAL="RUN_SERVER_SWITCH_COMMISSIONING:${RELEASE_SHA}:reset"
./scripts/run-server-switch-candidate-gate.sh --apply \
  --expected-sha "$RELEASE_SHA" --manifest "$CANDIDATE_MANIFEST" \
  --result-dir "$CANDIDATE_RESULT_DIR" \
  --recovery-key-revocation-receipt "$RECOVERY_KEY_REVOCATION_RECEIPT" \
  --commission-only --commission-identity-email-phase reset
unset SERVER_SWITCH_ACTION_APPROVAL
```

Evidence yalnız SHA, event hash, status/süre ve redacted domain içerir. Token, parola, bearer header,
CSRF değeri ve tam email görürsen kanıt geçersizdir ve ilgili secret döndürülür.
Her fazın `commission-identity-email-<phase>-<sha>.json` çıktısı, ayrı imzalanmış
`commission-origin-revocation-<phase>-<sha>.json(.asc)` içindeki exact SHA-256 digest'e bağlanır.
Wrapper başarıda da `EXIT/INT/TERM` hata yolunda da origin exception'ı kaldırır; no-header ve yanlış
header direct-origin bağlantıları abort, Cloudflare health 200 olmadan faz tamamlanmış sayılmaz.
Canlı `reset` fazı manual flag eksikse veya tek bir assertion bile `pass` değilse ağ isteği yapmadan
durur; pending sonuçla başarılı final evidence üretmez.

## 10. Monitor ve alarm testi

```bash
./scripts/monitor.sh
```

Release SHA/image, container, API/SPA, DB/Redis/worker, disk/memory/TLS, queue lag, SendGrid freshness,
backup/WAL, Sentry Cron lifecycle ve independent heartbeat green olmalıdır. Ardından kontrollü tek check bozulur;
monitor non-zero çıkmalı ve `ALERT_EMAIL_TO` gerçek kanalına alarm ulaşmalıdır. Check eski haline getirilip
monitor tekrar green çalıştırılır. Secret URL/loglanmaz.

Gerçek inbox/on-call teslim kaydının içeriği repo dışında owner kasasında tutulur. Yalnız receipt
SHA-256 değeri exact release'e bağlanır; önce dry-run, sonra action-time onayla marker yazılır:

```bash
./scripts/record-monitor-alert-evidence.sh --dry-run \
  --expected-sha <full-40hex> --receipt-sha256 <receipt-sha256>
./scripts/record-monitor-alert-evidence.sh --apply \
  --expected-sha <full-40hex> --receipt-sha256 <receipt-sha256> \
  --approval CONFIRM_MONITOR_ALERT_DELIVERED
```

Server-switch sırasında reset/restore'dan **önce** dört schedule birden başlatılmaz. Target hazırlığı
timer'ları enabled fakat inactive bırakır; `--reset-target` monitor/WAL timer ve service'lerini ayrıca
stopped tutar. Restore, external v4 imza ve recovery-key revocation PASS olduktan sonra ilk WAL archive
ve monitor manuel çalıştırılır. Ardından T0 gözlemi için yalnız monitor+WAL timer'ları başlatılıp exact
active/read-back alınır; backup ve PITR timer'ları inactive kalır:

```bash
./scripts/wal-archive.sh --archive
./scripts/monitor.sh
sudo systemctl start neryth-monitor.timer neryth-wal-archive.timer
systemctl show neryth-monitor.timer neryth-wal-archive.timer \
  --property=LoadState,ActiveState,UnitFileState,NextElapseUSecRealtime
```

İlk write canary ve forward validation green olduktan sonra full schedule installer dry-run/apply ile
dört timer'ın canonical sahipliğini devralır:

```bash
sudo ./scripts/install-production-schedules.sh --dry-run \
  --project-dir /home/nerythdeploy/neryth --run-as nerythdeploy \
  --state-dir /home/nerythdeploy/.local/state/neryth
sudo ./scripts/install-production-schedules.sh --apply \
  --project-dir /home/nerythdeploy/neryth --run-as nerythdeploy \
  --state-dir /home/nerythdeploy/.local/state/neryth
systemctl list-timers 'neryth-*'
```

Monitor 5 dakikada, WAL saatte, logical backup gecelik ve physical PITR base haftalık çalışır.
Next/last run ve ilk servis çıktıları `journalctl -u <unit>` ile read-back edilir.

## 10.1 Dış aday 100 VU / 30 dakika gate

Bu gate, beş dakikalık `07-release-100vu.js` yerel backend/DB regresyon zarfının yerine geçmez; onu
tamamlayan pre-DNS dış-origin soak’tır. Bu bölüm komut sözleşmesini tanımlar; gerçek `--apply` yalnız
§12.1 target restore + external v4 imza + recovery-key revocation receipt tamamlandıktan sonra koşar.
Owner-only (`0600`) manifest şu exact alanları içerir:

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
  --result-dir /absolute/private/candidate-evidence \
  --recovery-key-revocation-receipt /home/nerythdeploy/.local/state/neryth/server-switch-recovery-key-revocation-<set-id>.json
```

Fixed Neryth originleri normalde yalnız Cloudflare peer IP'lerini kabul eder. `--apply` runner'ına
owner-only environment injection ile birlikte ve yalnız bu pencere için şu iki değer verilir:

- `NERYTH_CANDIDATE_SOURCE_CIDR=<runner-public-ip>/32` — tek canonical public IPv4 host CIDR;
- `NERYTH_CANDIDATE_ORIGIN_ATTESTATION=<fresh-base64url-secret>` — 43–128 karakter base64url.

Runner bu değerleri pinned SSH kanalıyla target frontend'e geçici `SERVER_SWITCH_CANDIDATE_SOURCE_CIDR`
ve `SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION` olarak uygular. Attestation manifest, argv, log,
result veya receipt'e yazılmaz. K6 `setup()` önce attested `/api/v1/health` çağrısında exact 200
görmezse 30 dakikalık senaryolar başlamaz. CIDR tek başına ya da header tek başına origin kapısını
açamaz.

Load testi dış sistem trafiğidir. Tam bu SHA için action-time owner onayı
`RUN_SERVER_SWITCH_CANDIDATE_LOAD:<full-40hex>` güvenli secret injection ile verildikten sonra aynı
komut `--apply` ile çalıştırılır. `RELEASE_EVIDENCE_SIGNING_FINGERPRINT` tam 40-hex pinned private-key
fingerprint'idir. Runner Host override kullanır, strict SSH ile 15 saniyede bir target resource sample
alır, threshold ihlalinde non-zero çıkar ve `candidate-gate-<full-40hex>.json` receipt'ini detached GPG
imzasıyla hemen read-back eder.

Komut PASS, FAIL, SIGINT veya SIGTERM ile biter bitmez target secret store'dan iki candidate-origin
değeri de silinir ve frontend normal Compose environment'ıyla yeniden yaratılır. Read-back'te
no-header ve yanlış-header doğrudan origin istekleri yine bağlantı abort'u almalı; Cloudflare üzerinden
normal health yeşil kalmalıdır. Bu kapanış ayrıca
`candidate-origin-revocation-<full-40hex>.json` + `.asc` üretir; receipt, bu revocation evidence ve
imzasının digest'lerini bağlar. Direct-origin revoke receipt oluşmadan candidate receipt DNS veya
write-enable kanıtı olarak tüketilmez.

DNS onayından hemen önce fresh receipt tekrar tüketilir:

```bash
./scripts/verify-server-switch-candidate-receipt.sh \
  --expected-sha <full-40hex> \
  --target-ip <candidate-ip> \
  --receipt /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json \
  --signature /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json.asc \
  --revocation-evidence /absolute/private/candidate-evidence/candidate-origin-revocation-<full-40hex>.json \
  --revocation-signature /absolute/private/candidate-evidence/candidate-origin-revocation-<full-40hex>.json.asc \
  --commissioning-evidence-dir /absolute/private/candidate-evidence
```

Receipt 24 saatten eskiyse; p95 `>=400 ms`; hata `>=%0,5`; herhangi bir 429/drop/hostile failure;
CPU load/core `>=0,85`; host memory `>=%85`; disk/container sınırı ihlali; SHA/IP/image veya imza
fingerprint uyuşmazlığı; revocation'ın receipt core'undan eski olması; target env'de geçici key'lerin
kalması veya direct-origin negatif probe/Cloudflare health read-back'inin bozulması halinde DNS
değişimi **NO-GO**dur.

## 11. T-24 saat freeze

- Release SHA ve image digest dondurulur.
- Eski/yeni origin health, backup ve PITR green.
- Cloudflare read-only preflight tekrar edilir.
- Open incident, stale backup/WAL veya queue backlog yok.
- GO authority ve pre/post-write rollback kararı imzalanır.
- `CUTOVER_WRITE_MODE=blocked` test edilir.
- Signed dış-aday receipt exact SHA/IP/image ID’leriyle tekrar doğrulanır.

### 11.1 Eski PG15 kaynağı exact release'e hizalama

Eski origin PostgreSQL 15 üzerinde kalıyorsa onu yerinde PG16'ya yükseltmek yasaktır. Son capture,
PG15 `pg_dump` → yeni origin PG16 `pg_restore` ileri-yönlü sınırında yapılır. Kaynakta yalnız aşağıdaki
immutable imaj ve açık compatibility modu kabul edilir; yeni/target host bu modu kullanamaz:

```dotenv
NERYTH_SOURCE_PG15_COMPAT_MODE=final-capture
NERYTH_POSTGRES_IMAGE=ankane/pgvector@sha256:d3a9d8ac27bb7e05e333ef25b634d2625adaa85336ab729954b9e94859bf6fa7
NERYTH_SCHEDULE_OWNER=legacy-cron
CUTOVER_WRITE_MODE=enabled
CUTOVER_CONTROL_PLANE_COMMISSIONING=false
```

Önce şifreli, imzalı ve immutable provider'a commit edilmiş `BACKUP_KIND=predeploy` seti kanıtlanır.
Kaynak host yeni target release'e yükseltilmez; plaintext legacy secret'lar nedeniyle yeni fail-closed
runtime'ı restore migration'ından önce source'a deploy etmek doğru değildir. Kaynak, capture sözleşmesini
içeren ve zaten çalışan immutable `<source-full-40hex>` SHA'sında kalır. Yalnız bu source SHA'nın
onaylı PG15/WAL compatibility config'i mevcut uygulama container'ları değiştirilmeden etkinleştirilir:

```bash
docker compose -f docker-compose.prod.yml pull wal-archive-init db
docker compose -f docker-compose.prod.yml up -d wal-archive-init
docker compose -f docker-compose.prod.yml up -d db redis
docker compose -f docker-compose.prod.yml exec -T db pg_isready \
  -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}"
```

Container image ID'si değişmemeli; server major `15`, `archive_mode=on`, exact `archive_command`,
`archive_timeout=300s` ve owner-only `0700` WAL spool read-back edilir. Kaynakta target
`<target-full-40hex>` için normal `deploy.sh` çalıştırılmaz. Rastgele tag, PG16 target bootstrap veya
sürüm/imaj uyuşmazlığı NO-GO'dur.
Kaynak yazma modu 01:45 sınırına kadar `enabled` kalır.

## 12. Pazar 02:00–04:00 cutover

### 01:45

Önce **eski/source origin** exact release üzerinde yazmaya kapatılır; yeni/target zaten blocked’dur:

```bash
./scripts/set-cutover-write-mode.sh --dry-run \
  --mode blocked --expected-sha <source-full-40hex>

# Dry-run çıktısı owner tarafından o anda onaylandıktan sonra token history'ye yazılmadan okunur:
read -rsp 'CUTOVER_WRITE_APPROVAL_TOKEN: ' CUTOVER_WRITE_APPROVAL_TOKEN; printf '\n'
./scripts/set-cutover-write-mode.sh --apply \
  --mode blocked --expected-sha <source-full-40hex> \
  --approval-token "$CUTOVER_WRITE_APPROVAL_TOKEN"
unset CUTOVER_WRITE_APPROVAL_TOKEN
```

Bu komut source SHA ile eski hostta çalıştırılır; target zaten yeni SHA'da blocked olduğunu ayrı
runtime/manifest read-back ile kanıtlar. Kaynakta `CUTOVER_CONTROL_PLANE_COMMISSIONING=false` kalır;
hedefte admin commissioning gerekiyorsa ayrı onayla yalnız exact admin login/session step-up/passkey/
recovery allowlist'i için `true` yapılır ve gözlem biter bitmez tekrar `false` read-back edilir. Eski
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
  --capture-source --expected-sha <source-full-40hex>

# Dry-run sonunda basılan exact token, yeniden yazılmadan action-time onay olarak verilir:
# capture-source:<source-full-40hex>:<preflight-input-sha256>
# Yetkili secret injection, SERVER_SWITCH_DB_TRANSFER_APPROVAL değerini yalnız bu proses için sağlar.
./scripts/server-switch-db-transfer.sh \
  --capture-source --expected-sha <source-full-40hex> --apply
```

Dry-run; owner-only env/state, exact SHA/image digest, runtime write-block, identity şeması, signer/WAL,
read-only B2 policy/key-scope, storage config ve protected-media dry-run kontrollerinin tamamını gerçekten
çalıştırır. Apply aynı girdileri approval sonrasında ilk mutation’dan hemen önce yeniden doğrular. Eski
hosttaki legacy manual/photo dosyalarını private object storage’a idempotent biçimde taşır ve local
plaintext’i silmez. Backend/worker stopped ve app DB session sayısı sıfırken tek owner transaction içinde
tüm tenant kullanıcı/admin access epoch’larını yükseltir; refresh token ve admin session’ları revoke,
device session’ları inactive yapar. Ardından final `predeploy` signed/off-site backup ile WAL commitini
alır; bütün kritik satır sayıları ile PostgreSQL insert/update/delete sayaçlarının backup boyunca sabit
kaldığını kanıtlar. Owner-only signed checkpoint yalnız bounded sayaçları ve identity epoch hash’ini
içerir; token, credential veya kişisel veri içermez. Checkpoint JSON + `.asc` dosyası güvenli yönetim
kanalıyla target hosta aktarılır; eski host blocked kalır.

Yeni/target host her restore denemesinden önce canonical reset akışından geçirilir; "zaten boş" varsayımı
reset marker'ının yerine geçmez. Target exact SHA'da tracked-clean, `CUTOVER_WRITE_MODE=blocked` ve
`CUTOVER_CONTROL_PLANE_COMMISSIONING=false` olmalıdır. Redis/uploads sıfır, backend/worker blocked,
monitor ve WAL systemd unit'leri mevcut değilse reset **NO-GO**dur:

```bash
./scripts/server-switch-db-transfer.sh \
  --reset-target --expected-sha <target-full-40hex>

# Dry-run çıktısındaki exact reset-target:<sha>:<preflight-input-sha256> history'ye yazılmadan okunur.
read -rsp 'SERVER_SWITCH_DB_TRANSFER_APPROVAL: ' SERVER_SWITCH_DB_TRANSFER_APPROVAL; printf '\n'
export SERVER_SWITCH_DB_TRANSFER_APPROVAL
./scripts/server-switch-db-transfer.sh \
  --reset-target --expected-sha <target-full-40hex> --apply
unset SERVER_SWITCH_DB_TRANSFER_APPROVAL
```

Apply monitor/WAL schedule'larını ve writer'ları durdurur, app DB session'larını sıfırlar, target DB'nin
şifreli pre-reset snapshot'ını alır, DB'yi drop/create eder, migration'ları uygular ve migration'ın
oluşturduğu provider-state satırları dahil tüm domain tablolarını temizler. Başarı receipt'i
`${NERYTH_STATE_DIR:-$HOME/.local/state/neryth}/server-switch-target-reset-<target-full-40hex>.json`,
şifreli snapshot ve bunların exact digest'lerini bağlar. Başarıda da hatada da writer, monitor ve WAL
unit'leri stopped kalır. Aynı SHA için mevcut marker overwrite edilmez; tekrar deneme yeni incelenmiş
state/incident kararı gerektirir.

Ardından target restore dry-run yapılır. Signed checkpoint, exact restore-set availability, taze target
reset marker'ı ve boş hedef read-only doğrulandıktan sonra dry-run’ın bastığı
`restore-target:<target-full-40hex>:<predeploy-set-id>:<preflight-input-sha256>` token'ı ayrı onayla secret
injection üzerinden aynen verilir; ardından destructive restore uygulanır:

```bash
./scripts/server-switch-db-transfer.sh \
  --restore-target --expected-sha <target-full-40hex> \
  --checkpoint /home/nerythdeploy/.local/state/neryth/server-switch-source-<set-id>.json

# Yetkili secret injection, dry-run çıktısındaki exact token’ı yalnız bu proses için sağlar.
./scripts/server-switch-db-transfer.sh \
  --restore-target --expected-sha <target-full-40hex> \
  --checkpoint /home/nerythdeploy/.local/state/neryth/server-switch-source-<set-id>.json \
  --apply
```

Target restore yalnız tüm public domain tabloları, uploads volume’u ve Redis’i boş olan, canonical reset
kanıtlı blocked hedefte çalışır. Checkpoint imzası ile backup manifest hash’i eşleşmeden decrypt/restore etmez;
backend/worker’ı durdurur, `pg_restore`, Prisma migration,
legacy manual/photo object-storage migration ve source↔target count karşılaştırmasını tamamlar.
Eski access epoch’larının geçersiz olduğunu ve aktif refresh/device/admin session sayısının sıfır
kaldığını signed source proof’una karşı yeniden doğrular. Readiness green olduğunda targetta **imzasız**
evidence v4 JSON ve exact `.sha256` sidecar üretir; targetta release-evidence private key bulunmaz ve
`.asc` üretilmez. `source_release_sha` signed source checkpoint'in güvenli runtime SHA'sını,
`release_sha` ise secret migration'ını içeren exact target SHA'yı ayrı ayrı bağlar. V4 ayrıca
`source_backup_manifest_sha256` ve
`evidence_signing_requirement:{scheme:"openpgp-detached",fingerprint:<RELEASE_EVIDENCE>}` alanlarını
zorunlu tutar. Write mode yine blocked kalır. Restore
başladıktan sonraki herhangi bir hata cleanup trap’iyle backend/worker’ı yeniden durdurur; target
stopped/blocked kalır ve DNS değişmez. Plaintext legacy upload kopyası bu adımda silinmez.

V4 JSON + `.sha256` pinned SSH ile owner-only trusted workstation'a indirilir. Sidecar'ın digest'i ve
basename'i read-back edilir; JSON içindeki exact fingerprint yerel
`RELEASE_EVIDENCE_SIGNING_FINGERPRINT` ile eşleşmelidir. JSON yalnız yerel release-evidence private
key'le detached-armored imzalanır ve **exactly one** `VALIDSIG` fingerprint read-back edilir. Targeta
yalnız `.asc` sibling geri yüklenir; targettaki canonical JSON değiştirilmez. Targettaki JSON,
`.sha256` ve `.asc` deploy-user-owned `0600`, regular ve symlink olmayan dosya değilse candidate/DNS/
write-enable **NO-GO**dur:

```bash
# Trusted workstation; <set-id> predeploy_YYYYMMDD_HHMMSS biçimindedir.
scp neryth-candidate:/home/nerythdeploy/.local/state/neryth/server-switch-target-<set-id>.json \
  /absolute/private/target-evidence/
scp neryth-candidate:/home/nerythdeploy/.local/state/neryth/server-switch-target-<set-id>.json.sha256 \
  /absolute/private/target-evidence/
(cd /absolute/private/target-evidence && sha256sum -c server-switch-target-<set-id>.json.sha256)
gpg --batch --armor --local-user "$RELEASE_EVIDENCE_SIGNING_FINGERPRINT" \
  --detach-sign --output /absolute/private/target-evidence/server-switch-target-<set-id>.json.asc \
  /absolute/private/target-evidence/server-switch-target-<set-id>.json
gpg --batch --status-fd 1 --verify \
  /absolute/private/target-evidence/server-switch-target-<set-id>.json.asc \
  /absolute/private/target-evidence/server-switch-target-<set-id>.json
scp /absolute/private/target-evidence/server-switch-target-<set-id>.json.asc \
  neryth-candidate:/home/nerythdeploy/.local/state/neryth/
ssh neryth-candidate 'chmod 600 "$HOME/.local/state/neryth/server-switch-target-<set-id>.json.asc"'
```

### 12.1 Restore için geçici private key'leri kaldırma

Restore imzası targetta read-back edildikten hemen sonra, candidate/DNS'den **önce**, target
`BACKUP_SIGNING_FINGERPRINT` değeri source backup signer'dan ayrı, targeta özel backup signer'a
çevrilmiş olmalıdır. Bu target signer'ın public+secret key'i; source backup signer, recovery recipient/
encryption subkey ve release-evidence signer'ın yalnız public key'leri target keyring'inde bulunur.
`RELEASE_EVIDENCE` private key targeta hiçbir anda yüklenmez.

Source backup signer private key targeta yüklenmez. Revocation dry-run/apply, source public key mevcut ve
secret component sayısı zaten `0` iken geçmelidir. Geçmiş/yanlış provisioning nedeniyle secret component
varsa script onu temizler; receipt hem `source_backup_secret_components_before` hem de
`source_backup_secret_components_remaining: 0` değerlerini action-time GPG read-back ile bağlar.

JIT source-signing/decryption secret temizliği canonical script ile yapılır:

```bash
./scripts/revoke-server-switch-recovery-keys.sh --dry-run \
  --expected-sha <target-full-40hex> \
  --target-evidence /home/nerythdeploy/.local/state/neryth/server-switch-target-<set-id>.json \
  --target-signature /home/nerythdeploy/.local/state/neryth/server-switch-target-<set-id>.json.asc \
  --source-backup-signer <source-backup-signing-primary-40hex> \
  --recovery-recipient <recovery-primary-40hex> \
  --recovery-encryption-subkey <recovery-encryption-subkey-40hex> \
  --target-backup-signer <target-backup-signing-primary-40hex>

# Dry-run çıktısındaki host/evidence/preflight-bound değer history'ye yazılmadan okunur.
read -rsp 'SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL: ' \
  SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL; printf '\n'
export SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL
./scripts/revoke-server-switch-recovery-keys.sh --apply \
  --expected-sha <target-full-40hex> \
  --target-evidence /home/nerythdeploy/.local/state/neryth/server-switch-target-<set-id>.json \
  --target-signature /home/nerythdeploy/.local/state/neryth/server-switch-target-<set-id>.json.asc \
  --source-backup-signer <source-backup-signing-primary-40hex> \
  --recovery-recipient <recovery-primary-40hex> \
  --recovery-encryption-subkey <recovery-encryption-subkey-40hex> \
  --target-backup-signer <target-backup-signing-primary-40hex>
unset SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL
```

Apply varsa beklenmedik source backup signer secret component'lerini ve recovery recipient/decryption
secret component'lerini siler; source secret zaten yoksa bunu güvenli/idempotent başlangıç kabul eder.
Public key'leri ve target backup signer secret'ını korur. Canlı GPG read-back,
exact host identity, v4 evidence digest+signature, blocked runtime ve commissioning=false tekrar
doğrulanır. Başarı receipt'i canonical
`server-switch-recovery-key-revocation-<set-id>.json` + `.sha256` olur. Candidate runner bu receipt'i
targettan tekrar okur ve signed candidate receipt'e digest/read-back olarak bağlar. Kısmi silme veya
read-back hatasında backend/worker stopped kalır; PASS receipt üretilmez; candidate/DNS/write-enable
yasaktır.

### Candidate tamamlandıktan sonra — exact Cloudflare DNS cutover

Externally signed target evidence v4, JIT recovery-key revocation receipt, signed candidate receipt ve
signed direct-origin revocation birlikte GO almadan bu faz başlamaz. Cloudflare token env dosyası
owner-only olur ve yalnız Zone DNS edit/read kapsamına sahip exact zone token'ını taşır. Script yalnız
şu dört proxied `A`, TTL `Auto (1)` kaydını yönetir; CNAME/TXT/MX/CAA dahil başka kayıt yoktur:

Bu zincirde Docker/Compose kullanan bütün local ve pinned-SSH read-back'ler exact `default` Docker
context'ini, `unix:///var/run/docker.sock` endpoint'ini ve `SkipTLSVerify=false` değerini doğrular.
`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `COMPOSE_PROJECT_NAME` benzeri ambient selector veya
kalıcı remote context varsa ilk Docker sink'inden önce fail-closed olunur; daemon metadata'sı loglanmaz.

- `neryth.com`
- `www.neryth.com`
- `app.neryth.com`
- `admin.neryth.com`

Önce fresh candidate verifier PASS alınır; ardından Cloudflare script read-only inventory'de zone ID,
record ID/name/type/content/proxied/TTL ve expected source `86.105.4.3` değerini bağlar. Apply her kayıt
için ID+before-value compare-and-swap yapar; drift varsa kısmi mutasyonu best-effort source'a geri alıp
FAIL döner. Inventory ile approval token 15 dakikalık ve target SHA/IP/artifact digest'lerine bağlıdır:

```bash
./scripts/verify-server-switch-candidate-receipt.sh \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --receipt /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json \
  --signature /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json.asc \
  --revocation-evidence /absolute/private/candidate-evidence/candidate-origin-revocation-<target-full-40hex>.json \
  --revocation-signature /absolute/private/candidate-evidence/candidate-origin-revocation-<target-full-40hex>.json.asc

./scripts/cloudflare-server-switch-dns.sh --dry-run --direction cutover \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --token-env-file /absolute/private/cloudflare-dns-token.env \
  --inventory /absolute/private/cloudflare-dns/cutover-inventory.json \
  --receipt /absolute/private/cloudflare-dns/cutover-receipt.json \
  --candidate-receipt /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json \
  --candidate-signature /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json.asc \
  --candidate-revocation-evidence /absolute/private/candidate-evidence/candidate-origin-revocation-<target-full-40hex>.json \
  --candidate-revocation-signature /absolute/private/candidate-evidence/candidate-origin-revocation-<target-full-40hex>.json.asc

# Aynı inventory/artifact'ler ve history'ye yazılmadan okunan fresh dry-run token'ı:
read -rsp 'CLOUDFLARE_DNS_APPROVAL_TOKEN: ' CLOUDFLARE_DNS_APPROVAL_TOKEN; printf '\n'
./scripts/cloudflare-server-switch-dns.sh --apply --direction cutover \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --token-env-file /absolute/private/cloudflare-dns-token.env \
  --inventory /absolute/private/cloudflare-dns/cutover-inventory.json \
  --receipt /absolute/private/cloudflare-dns/cutover-receipt.json \
  --candidate-receipt /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json \
  --candidate-signature /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json.asc \
  --candidate-revocation-evidence /absolute/private/candidate-evidence/candidate-origin-revocation-<target-full-40hex>.json \
  --candidate-revocation-signature /absolute/private/candidate-evidence/candidate-origin-revocation-<target-full-40hex>.json.asc \
  --approval-token "$CLOUDFLARE_DNS_APPROVAL_TOKEN"
unset CLOUDFLARE_DNS_APPROVAL_TOKEN
```

Apply dört kaydı full read-back eder; authoritative ve public resolver sonuçlarını kaydeder ve **imzasız**
canonical receipt + `.sha256` üretir. Release private key Cloudflare host/token prosesine verilmez.
Cutover inventory/receipt'inde rollback-only `targetBlockedBindings` alanı exact
`{attestationSha256:"",signatureSha256:"",observedAt:""}` olur; dolu binding veya rollback
argümanları cutover yönünde fail-close edilir.
Trusted workstation sidecar'ı read-back eder, receipt'i local `RELEASE_EVIDENCE` key'iyle detached
imzalar ve exact-one `VALIDSIG` doğrular:

```bash
(cd /absolute/private/cloudflare-dns && sha256sum -c cutover-receipt.json.sha256)
gpg --batch --armor --local-user "$RELEASE_EVIDENCE_SIGNING_FINGERPRINT" \
  --detach-sign --output /absolute/private/cloudflare-dns/cutover-receipt.json.asc \
  /absolute/private/cloudflare-dns/cutover-receipt.json
gpg --batch --status-fd 1 --verify /absolute/private/cloudflare-dns/cutover-receipt.json.asc \
  /absolute/private/cloudflare-dns/cutover-receipt.json
```

Farklı ağlardan certificate, landing, SPA, API ve blocked-write kontrol edilir. Bu external imza
read-back'inin tamamlandığı an `T0`dır; cache purge gerekiyorsa ayrı scoped purge tokenı ve ayrı owner
onayıyla yapılır, DNS tokenının yetkisi genişletilmez.

### T0–T0+60 dakika — write-blocked observation

Tam 60 dakika yeni sistem blocked kalır. Bu süre operatör kronometresiyle değil canonical attester ile
ölçülür. T0, signed DNS receipt'in yerel RELEASE key ile doğrulandığı andır. Her 60 saniyede target
blocked/runtime/image/marker/reservation/origin-revocation/fresh-monitor, Cloudflare health ve dört sabit
proxied A kaydının exact target IP içeriği yeniden okunur; sample gap 120 saniyeyi aşamaz. Mid-soak DNS
drift'i, stale monitor veya tek bir failed read-back imzalı PASS üretmez:

```bash
./scripts/attest-server-switch-post-dns-soak.sh \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --ssh-alias neryth-candidate \
  --dns-receipt /absolute/private/cloudflare-dns/cutover-receipt.json \
  --dns-signature /absolute/private/cloudflare-dns/cutover-receipt.json.asc \
  --candidate-receipt /absolute/private/candidate-evidence/candidate-gate-<target-full-40hex>.json \
  --token-env-file /absolute/private/cloudflare-dns-token.env \
  --output /absolute/private/cloudflare-dns/post-dns-soak-<target-full-40hex>.json
```

Çıktı ve `.asc` owner-only olmalı; duration en az 3600 saniye, max gap en çok 120 saniye ve commissioning
set digesti candidate receipt ile exact eşleşmelidir. Bu sırada iki tenant isolation smoke, login,
read/session, signed webhook retry ve queue observation da tamamlanır. Kritik hata varsa yeni sistem
blocked bırakılır ve yalnız aşağıdaki signed pre-write rollback prosedürü çalıştırılabilir.

GO sahipleri, eski kanıt yolları ve tek kullanımlık apply onayı hazır olduktan sonra trusted workstation
son action-time snapshot'ını üretir. Bu komut signed soak'ı yeniden doğrular, Cloudflare API'den dört
sabit A kaydını exact ID/name/target-IP/proxied/TTL Auto sözleşmesiyle tekrar okur ve pinned SSH üzerinden
deploy lock altında target SHA/host identity/images, blocked mode, commissioning=false, candidate exception
revocation ve marker/reservation yokluğunu yeniden örnekler. Rastgele 64-hex nonce'lu RELEASE-signed
kanıtı hem local owner-only output'a yazar hem de SSH stdin üzerinden target canonical
`/home/nerythdeploy/.local/state/neryth/server-switch-write-activation-evidence/` dizinine aktarır:

```bash
./scripts/attest-server-switch-write-activation.sh \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --ssh-alias neryth-candidate \
  --post-dns-soak /absolute/private/cloudflare-dns/post-dns-soak-<target-full-40hex>.json \
  --post-dns-soak-signature /absolute/private/cloudflare-dns/post-dns-soak-<target-full-40hex>.json.asc \
  --token-env-file /absolute/private/cloudflare-dns-token.env \
  --output /absolute/private/cloudflare-dns/write-activation-<target-full-40hex>-<fresh-run-id>.json
```

Target runtime örneği önce alınır; Cloudflare dört-record inventory read-back'i en son, 10 saniyelik
total deadline ile tamamlanır. Provider read-back tamamlanma zamanı signed
`cloudflareDnsInventory.sampledAt` ve `observedAt` değeridir; target örneği bu ana göre en fazla 15
saniye eski olabilir. Böylece yavaş SSH, eski DNS durumunu taze kanıt gibi gösteremez.
Cloudflare tokenı ve `RELEASE_EVIDENCE` private key targeta gönderilmez; target yalnız attestation ve
detached imzanın canonical kopyalarını alır. `observedAt` → `expiresAt` penceresi tam 60 saniyedir.
Aşağıdaki dry-run ve apply bu 60 saniye dolmadan tamamlanmalıdır; 15 dakikalık approval token süresi bu
daha kısa gate'i genişletmez. Süre apply'den önce dolarsa attester yeni kanıtı yayınlamadan önce eski
canonical kanıtın RELEASE imzasını, owner/mode/file-set sözleşmesini ve gerçekten expired olduğunu target
deploy lock altında doğrular; kanıtı silmeden atomik
`server-switch-write-activation-expired-<old-nonce>/` audit dizinine taşır. Hâlâ canlı, bozuk, imzasız,
yanlış signer'lı veya aynı nonce audit hedefi mevcut kanıt overwrite edilmez ve süreç fail-closed durur.

### T0+60 dakika — target write-enable

Tüm GO kayıtlarından sonra `BACKUP_SIGNING_FINGERPRINT` distinct target backup signer'a,
`RELEASE_EVIDENCE_SIGNING_FINGERPRINT` ise restore/candidate/revocation/DNS kanıtlarının tam 40-hex
local signer fingerprint'ine pinlidir. Target restore, candidate, direct-origin revocation ve DNS
receipt+signature artifact'leri owner-only (`0600`), absolute, canonical ve symlink olmayan yollardadır.
Canonical recovery-key revocation receipt + `.sha256` target state'te kalır. Dry-run/apply aynı target
IP'yi ve aynı artifact'leri tüketir; target canonical write-activation dizini ayrıca CLI argümanı olmadan
zorunlu okunur ve approval nonce/expiry dahil bütün digest'leri bağlar:

```bash
./scripts/set-cutover-write-mode.sh --dry-run \
  --mode enabled --expected-sha <full-40hex> \
  --target-ip <candidate-ip> \
  --target-restore-evidence /home/nerythdeploy/.local/state/neryth/server-switch-target-<predeploy-set-id>.json \
  --target-restore-signature /home/nerythdeploy/.local/state/neryth/server-switch-target-<predeploy-set-id>.json.asc \
  --candidate-receipt /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json \
  --candidate-signature /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json.asc \
  --candidate-revocation-evidence /absolute/private/candidate-evidence/candidate-origin-revocation-<full-40hex>.json \
  --candidate-revocation-signature /absolute/private/candidate-evidence/candidate-origin-revocation-<full-40hex>.json.asc \
  --cloudflare-dns-receipt /absolute/private/cloudflare-dns/cutover-receipt.json \
  --cloudflare-dns-signature /absolute/private/cloudflare-dns/cutover-receipt.json.asc \
  --post-dns-soak-attestation /absolute/private/cloudflare-dns/post-dns-soak-<full-40hex>.json \
  --post-dns-soak-signature /absolute/private/cloudflare-dns/post-dns-soak-<full-40hex>.json.asc

# Dry-run çıktısı ve rollback boundary owner tarafından onaylanır; token history'ye yazılmaz:
read -rsp 'CUTOVER_WRITE_APPROVAL_TOKEN: ' CUTOVER_WRITE_APPROVAL_TOKEN; printf '\n'
./scripts/set-cutover-write-mode.sh --apply \
  --mode enabled --expected-sha <full-40hex> \
  --target-ip <candidate-ip> \
  --target-restore-evidence /home/nerythdeploy/.local/state/neryth/server-switch-target-<predeploy-set-id>.json \
  --target-restore-signature /home/nerythdeploy/.local/state/neryth/server-switch-target-<predeploy-set-id>.json.asc \
  --candidate-receipt /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json \
  --candidate-signature /absolute/private/candidate-evidence/candidate-gate-<full-40hex>.json.asc \
  --candidate-revocation-evidence /absolute/private/candidate-evidence/candidate-origin-revocation-<full-40hex>.json \
  --candidate-revocation-signature /absolute/private/candidate-evidence/candidate-origin-revocation-<full-40hex>.json.asc \
  --cloudflare-dns-receipt /absolute/private/cloudflare-dns/cutover-receipt.json \
  --cloudflare-dns-signature /absolute/private/cloudflare-dns/cutover-receipt.json.asc \
  --post-dns-soak-attestation /absolute/private/cloudflare-dns/post-dns-soak-<full-40hex>.json \
  --post-dns-soak-signature /absolute/private/cloudflare-dns/post-dns-soak-<full-40hex>.json.asc \
  --approval-token "$CUTOVER_WRITE_APPROVAL_TOKEN"
unset CUTOVER_WRITE_APPROVAL_TOKEN
```

Script restore, candidate, direct-origin revocation, DNS ve post-DNS soak detached imzalarını exact
pinned fingerprint ile read-back eder; restore v4, recovery-key live read-back, üç commissioning fazı,
candidate/direct-origin revocation, DNS cutover ve tam bir saatlik soak'ın 24 saatten taze ve doğru sırada,
SHA/IP/path/image/workload/threshold sözleşmelerinin exact olduğunu doğrular. Ayrıca canonical activation
kanıtının RELEASE imzasını, exact 60 saniyelik süresini, signed soak digest'lerini, canlı DNS inventory
digest'ini, host identity/images ve commissioning=false bağlarını tekrar doğrular. Artifact, canonical JIT
receipt, activation nonce veya digest dry-run sonrasında değişirse apply mutasyondan önce fail-close olur.

Apply activation nonce'unu tek kullanımlık olarak atomik biçimde
`server-switch-write-activation-consumed-<nonce>/` audit dizinine taşır ve owner-only consumption marker
üretir. Snapshot tüketildikten sonra fakat ilk runtime/env mutasyonundan önce hata olursa yeniden deneme
eski nonce'u kullanmaz: kök neden giderilir, trusted workstation komutu yeni `<fresh-run-id>` ile yeniden
çalıştırılır ve yeni 60 saniyelik snapshot tüketilir. Consumed audit dizinleri veya önceki local kanıtlar
silinmez, yeniden adlandırılmaz ve overwrite edilmez.

Apply, enabled worker'ı başlatmadan önce target state'te owner-only `0400` canonical
`server-switch-write-boundary-crossed.json` one-way marker'ını atomik ve overwrite etmeyen biçimde
yayımlar. `--mode blocked` bu marker'ı silmez. Marker'ın yayımlandığı an post-write rollback sınırıdır;
worker daha sonra başlatılamasa veya mode tekrar blocked'a alınsa bile target artık pre-write kabul
edilemez. İlk kontrollü business write tenant A test work order’dır; tenant B erişimi reddedilir.
Enable tamamlanır tamamlanmaz trusted workstation Cloudflare API'den aynı dört record ID/name için exact
target IP, `proxied=true`, `ttl=1` read-back'ini tekrar yapar. Bu post-enable kontrol generic health/TLS
kontrolünün yerine geçmez; Cloudflare tokenı yine targeta taşınmaz.

### T0+60 dakika–04:00

Invitation/mail feedback, forgot/reset/change password, work order, photo/manual/RAG, scheduler ve
queue drain doğrulanır. Error rate/p95, DB connections/locks, disk/memory gözlenir.

## 13. Rollback komut disiplini

### İlk write öncesi

Bu yol yalnız canonical `server-switch-write-boundary-crossed.json` marker'ı targetta **hiç
oluşmadıysa** çalışır. Worker'ın o anda stopped olması veya mode'un sonradan blocked yapılması bu
kanıtın yerine geçmez. Target blocked kalır. DNS'e dokunmadan hemen önce trusted workstation pinned
SSH üzerinden pre-DNS target-blocked attestation A üretir; script marker varlığında koşulsuz fail eder:

```bash
./scripts/attest-server-switch-target-blocked.sh \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --ssh-alias neryth-candidate \
  --output /absolute/private/prewrite-rollback/target-blocked-pre-dns.json
```

Attester aynı target deploy lock altında owner-only `0400`
`/home/nerythdeploy/.local/state/neryth/server-switch-prewrite-rollback-reservation.json` dosyasını
atomik/non-overwriting yayımlar. Signed attestation reservation path, 64-hex nonce, SHA-256, timestamp ve
target host-identity digest'ini taşır. Bu rezervasyon mevcutken `set-cutover-write-mode.sh --mode enabled`
dry-run/apply ve already-enabled fast-path koşulsuz fail eder; symlink veya bozuk reservation incident
olarak ele alınır, silinerek bypass edilmez.

Cloudflare rollback dry-run/apply attestation A ve detached signature'ını zorunlu alır; her ikisinde de
canlı target marker-absence/blocked/origin-revoked/SHA/IP ve exact durable reservation read-back yapar.
Exact dört A kaydını CAS ile
source `86.105.4.3` değerine döndürür; inventory ve receipt
`targetBlockedBindings` ile attestation/signature ve reservation tuple'ını bağlar. Cutover yönü bu
iki argümanı reddeder. Aynı inventory ve action token kullanılır:

```bash
./scripts/cloudflare-server-switch-dns.sh --dry-run --direction rollback \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --token-env-file /absolute/private/cloudflare-dns-token.env \
  --inventory /absolute/private/cloudflare-dns/rollback-inventory.json \
  --receipt /absolute/private/cloudflare-dns/rollback-receipt.json \
  --target-blocked-attestation /absolute/private/prewrite-rollback/target-blocked-pre-dns.json \
  --target-blocked-signature /absolute/private/prewrite-rollback/target-blocked-pre-dns.json.asc

read -rsp 'CLOUDFLARE_DNS_APPROVAL_TOKEN: ' CLOUDFLARE_DNS_APPROVAL_TOKEN; printf '\n'
./scripts/cloudflare-server-switch-dns.sh --apply --direction rollback \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --token-env-file /absolute/private/cloudflare-dns-token.env \
  --inventory /absolute/private/cloudflare-dns/rollback-inventory.json \
  --receipt /absolute/private/cloudflare-dns/rollback-receipt.json \
  --target-blocked-attestation /absolute/private/prewrite-rollback/target-blocked-pre-dns.json \
  --target-blocked-signature /absolute/private/prewrite-rollback/target-blocked-pre-dns.json.asc \
  --approval-token "$CLOUDFLARE_DNS_APPROVAL_TOKEN"
unset CLOUDFLARE_DNS_APPROVAL_TOKEN

(cd /absolute/private/cloudflare-dns && sha256sum -c rollback-receipt.json.sha256)
gpg --batch --armor --local-user "$RELEASE_EVIDENCE_SIGNING_FINGERPRINT" \
  --detach-sign --output /absolute/private/cloudflare-dns/rollback-receipt.json.asc \
  /absolute/private/cloudflare-dns/rollback-receipt.json
gpg --batch --status-fd 1 --verify /absolute/private/cloudflare-dns/rollback-receipt.json.asc \
  /absolute/private/cloudflare-dns/rollback-receipt.json
```

DNS rollback receipt external imzasından **sonra** trusted workstation fresh post-DNS attestation B
üretir. Bu ikinci örnek targetın hâlâ blocked, candidate origin exception'ı kaldırılmış, exact target
SHA/IP/image'lerde, canonical marker'ı absent ve `targetWriteBoundary` `not-crossed` olduğunu yeniden
kanıtlar. B ayrıca A/DNS receipt'teki aynı durable reservation tuple'ını yeniden bağlar. A ve B aynı
dosya olamaz; stale veya farklı reservation taşıyan attestation source reactivation'da kabul edilmez:

```bash
./scripts/attest-server-switch-target-blocked.sh \
  --expected-sha <target-full-40hex> --target-ip <candidate-ip> \
  --ssh-alias neryth-candidate \
  --output /absolute/private/prewrite-rollback/target-blocked-post-dns.json
```

Signed DNS rollback + fresh post-DNS target-blocked B artifact'leri source deploy user'a owner-only
aktarılır. Pre-DNS A yalnız DNS rollback'in güvenlik girdisi ve receipt binding'idir. Source
reactivation üç ayrı fazdır: source host önce canonical host/env/image/procedure-bound authorization
JSON üretir; JSON trusted workstation'a çekilip local RELEASE key'le imzalanır; source signed dry-run
15 dakikalık single-use token üretir; apply ancak aynı digest'lerle bu tokenı tüketir:

```bash
# Signed rollback evidence'i source owner-only state'e aktar ve 0600 read-back et.
scp /absolute/private/cloudflare-dns/rollback-receipt.json \
  /absolute/private/cloudflare-dns/rollback-receipt.json.asc \
  /absolute/private/prewrite-rollback/target-blocked-post-dns.json \
  /absolute/private/prewrite-rollback/target-blocked-post-dns.json.asc \
  neryth:/home/kaan/.local/state/neryth/
ssh neryth 'chmod 600 "$HOME/.local/state/neryth/rollback-receipt.json" \
  "$HOME/.local/state/neryth/rollback-receipt.json.asc" \
  "$HOME/.local/state/neryth/target-blocked-post-dns.json" \
  "$HOME/.local/state/neryth/target-blocked-post-dns.json.asc"'

# Source host: evidence doğrula ve canonical authorization üret.
./scripts/reactivate-server-switch-source.sh --prepare \
  --expected-sha <source-full-40hex> --target-sha <target-full-40hex> --target-ip <candidate-ip> \
  --dns-rollback-receipt /home/kaan/.local/state/neryth/rollback-receipt.json \
  --dns-rollback-signature /home/kaan/.local/state/neryth/rollback-receipt.json.asc \
  --target-blocked-attestation /home/kaan/.local/state/neryth/target-blocked-post-dns.json \
  --target-blocked-signature /home/kaan/.local/state/neryth/target-blocked-post-dns.json.asc \
  --authorization /home/kaan/.local/state/neryth/server-switch-source-reactivation-<source-full-40hex>.json

# Trusted workstation: authorization'ı indir, local RELEASE key'le imzala/read-back et, yalnız .asc'yi döndür.
scp neryth:/home/kaan/.local/state/neryth/server-switch-source-reactivation-<source-full-40hex>.json \
  /absolute/private/prewrite-rollback/
gpg --batch --armor --local-user "$RELEASE_EVIDENCE_SIGNING_FINGERPRINT" \
  --detach-sign --output /absolute/private/prewrite-rollback/server-switch-source-reactivation-<source-full-40hex>.json.asc \
  /absolute/private/prewrite-rollback/server-switch-source-reactivation-<source-full-40hex>.json
gpg --batch --status-fd 1 --verify \
  /absolute/private/prewrite-rollback/server-switch-source-reactivation-<source-full-40hex>.json.asc \
  /absolute/private/prewrite-rollback/server-switch-source-reactivation-<source-full-40hex>.json
scp /absolute/private/prewrite-rollback/server-switch-source-reactivation-<source-full-40hex>.json.asc \
  neryth:/home/kaan/.local/state/neryth/

# Source host: signed dry-run, sonra aynı artifact'ler + fresh token ile apply.
./scripts/reactivate-server-switch-source.sh --dry-run \
  --expected-sha <source-full-40hex> --target-sha <target-full-40hex> --target-ip <candidate-ip> \
  --dns-rollback-receipt /home/kaan/.local/state/neryth/rollback-receipt.json \
  --dns-rollback-signature /home/kaan/.local/state/neryth/rollback-receipt.json.asc \
  --target-blocked-attestation /home/kaan/.local/state/neryth/target-blocked-post-dns.json \
  --target-blocked-signature /home/kaan/.local/state/neryth/target-blocked-post-dns.json.asc \
  --authorization /home/kaan/.local/state/neryth/server-switch-source-reactivation-<source-full-40hex>.json \
  --authorization-signature /home/kaan/.local/state/neryth/server-switch-source-reactivation-<source-full-40hex>.json.asc

read -rsp 'SOURCE_REACTIVATION_APPROVAL_TOKEN: ' SOURCE_REACTIVATION_APPROVAL_TOKEN; printf '\n'
./scripts/reactivate-server-switch-source.sh --apply \
  --expected-sha <source-full-40hex> --target-sha <target-full-40hex> --target-ip <candidate-ip> \
  --dns-rollback-receipt /home/kaan/.local/state/neryth/rollback-receipt.json \
  --dns-rollback-signature /home/kaan/.local/state/neryth/rollback-receipt.json.asc \
  --target-blocked-attestation /home/kaan/.local/state/neryth/target-blocked-post-dns.json \
  --target-blocked-signature /home/kaan/.local/state/neryth/target-blocked-post-dns.json.asc \
  --authorization /home/kaan/.local/state/neryth/server-switch-source-reactivation-<source-full-40hex>.json \
  --authorization-signature /home/kaan/.local/state/neryth/server-switch-source-reactivation-<source-full-40hex>.json.asc \
  --approval-token "$SOURCE_REACTIVATION_APPROVAL_TOKEN"
unset SOURCE_REACTIVATION_APPROVAL_TOKEN
```

Source apply Caddy ve worker'ı önce fence eder; backend exact source image ile enabled/healthy olmadan
worker başlamaz. `.env`/backend/worker mutasyonundan hemen önce pinned `neryth-candidate` SSH read-back'i
exact reservation SHA/nonce/host identity, target blocked mode ve marker absence'i target deploy lock
altında yeniden doğrular. Worker start source write-boundary'dir; worker sonrası ve Caddy öncesi aynı
reservation'ın hâlâ kalıcı olduğu tekrar okunur. Reservation target decommission veya imzalı incident
reconciliation tamamlanana dek kaldırılmaz. Bu noktaya dek hata source'u tekrar blocked'a
alır; worker başladıktan sonraki hata Caddy'yi fenced tutup forward-fix ister. Script dışı `.env`
değişikliği veya `set-cutover-write-mode.sh --mode enabled` ile source açmak yasaktır.
Source ile target hiçbir anda eşzamanlı write kabul etmez.

### İlk write sonrası

Canonical write-boundary marker yayımlandıktan sonra `cloudflare-server-switch-dns.sh --direction
rollback`, target-blocked attestation ve source-reactivation prosedürü **çalıştırılmaz**. Marker worker
başlamamış, worker tekrar durmuş veya mode yeniden blocked olmuş olsa da kalıcıdır.
DNS-only rollback yasaktır. Incident commander şu kararlardan birini seçer:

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
