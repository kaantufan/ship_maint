# Neryth Server Switch ve Üretim Devreye Alma Planı

> Yetkili dal: `server_switch`
> Hedef altyapı: Hostinger KVM 4, Almanya, Ubuntu 24.04 LTS, PostgreSQL 16 + pgvector
> Geçiş penceresi: Pazar 02:00–04:00 Europe/Istanbul
> Durum: depo içi hazırlık uygulanıyor; sağlayıcı, üretim ve DNS adımları ayrıca onay bekler
> RPO: en fazla 1 saat · RTO: en fazla 4 saat

Bu belge karar ve kabul ölçütlerinin tek kaynağıdır. Operatör komut sırası
[`docs/runbooks/server-switch-runbook.md`](docs/runbooks/server-switch-runbook.md) içindedir.
HTML dosyası yalnız yönetici özetidir; çelişkide bu Markdown belge kazanır.

## 1. Amaç, sınır ve değişmezler

Amaç, Neryth’i mevcut sunucudan temiz bir Hostinger kurulumuna geçirirken kimlik, mail,
dosya, tenant/facility izolasyonu ve kurtarma yeteneğini birlikte kanıtlamaktır. Mevcut verinin
demo/test olması veri doğrulamasını veya rollback disiplinini kaldırmaz.

Değişmezler:

- Her tenant verisi `companyId`, gerekli her operasyonel veri ayrıca `facilityId` ile sınırlıdır.
- RBAC deny-by-default kalır; `SUPER_ADMIN` tenant kullanıcı yüzeyinden yönetilemez.
- Self-service kayıt kapalıdır. Hesap yaşam döngüsünün tek yazma yüzeyi `/api/tenant-access`tır.
- Eski `/api/personnel` oluşturma/kimlik alanı mutasyonları açık ve canonical hata ile reddedilir.
- Üretim sırları Git’e, komut satırına, loga veya commissioning kanıtına yazılmaz.
- Uygulama dosyaları ve yedekler iki ayrı private B2 kovası ve iki ayrı credential ile çalışır.
- Üretimde local storage kabul edilmez; bakım fotoğrafları ve manualler object storage’a gider.
- Target one-way write-boundary marker'ı yayımlandıktan sonra DNS’i tek başına eski sisteme çevirmek
  rollback değildir; marker worker başlamasa veya mode tekrar blocked olsa bile kalıcıdır.

## 2. Yetki ve durma noktaları

Depo içi kod, test, doküman ve hazırlık komutları `server_switch` dalında uygulanır. Aşağıdaki
işlemlerin her biri için, ilk mutation’dan hemen önce sahibin açık onayı zorunludur:

- Hostinger satın alma, sunucu oluşturma veya yeniden kurma;
- üretim sırlarını üretme/değiştirme;
- SendGrid, Cloudflare, Backblaze B2 veya Sentry ayarı değiştirme;
- DNS origin değişimi veya cache purge;
- veri silme/sıfırlama;
- eski sunucu/Supabase kapatma.

Onay bir adımı kapsar; sonraki bağımsız sağlayıcı mutasyonuna otomatik taşınmaz. Komutlar önce
`--dry-run` veya read-only doğrulamayla çözülür. Hedef belirsizse işlem durur.

## 3. Sabit kararlar ve kapasite

| Alan | Karar | Kabul ölçütü |
|---|---|---|
| Sunucu | Hostinger KVM 4, Almanya | Root dry-run: Ubuntu 24.04, interface/effective SSH port/CPU/RAM/root disk/hostname JSON receipt'i satın alınan SKU ile eşleşir |
| Veritabanı | PostgreSQL 16 + pgvector | Image digest sabit; `vector` extension ve 1536 boyutlu probe geçer |
| Uygulama dosyaları | Private B2 app bucket | Uygulama credential’ı yalnız gereken object işlemlerine sahip |
| Yedek | Ayrı private immutable B2 backup bucket | SSE-B2, Object Lock ve lifecycle read-back ile doğrulanır |
| Mail | Genel SMTP + davet için ayrı SendGrid credential | Credential reuse startup’ta reddedilir |
| Edge | Cloudflare + Caddy | Yalnız 80/443; SSH yalnız yönetim kaynağı; DB/Redis dışarı kapalı |
| İzleme | Sentry + yerel monitor + bağımsız uptime heartbeat | Failure alert ve bağımsız probe gerçek teslimle kanıtlanır |
| Kesinti | Pazar 02:00–04:00 TRT | İlk 60 dakika write-blocked, doğrulama sonrası enable |

KVM 4 seçimi başlangıç kapasitesidir, performans garantisi değildir. Bu plan sayısal CPU/RAM/disk
minimumu tanımlamaz; bootstrap uydurma bir limit uygulamak yerine root dry-run receipt'ini satın
alma SKU'suna karşı operator read-back'ine bırakır. 100 VU release profili, p95 ve hata oranı
hedefleri geçmeden DNS değişmez. Disk büyümesi, DB bağlantısı ve worker backlog eşikleri 7 günlük
gözlemde yeniden kalibre edilir.

## 4. Branch, kirli çalışma alanı ve exact-SHA sürüm sözleşmesi

1. Yetkili geliştirme dalı adı tam olarak `server_switch`tır.
2. Başlangıç HEAD’i ve kirli dosyalar kaydedilir. Kullanıcıya ait modified/untracked dosyalar
   stage, revert, clean, delete veya başka worktree’ye kopyalanmaz.
3. Uygulama temiz ve izole worktree’de hazırlanır; yalnız onaylı commit’ler `server_switch`a
   fast-forward edilir.
4. Full quality gate sonrası tam 40 karakter SHA dondurulur.
5. Canlı sunucunun `deployed-sha`, server HEAD ve remote branch SHA değerleri read-only doğrulanır.
6. Canlı baz `server_switch` ile ayrışıyorsa doğrudan deploy edilmez. Canlı SHA üzerinde geçici
   bir release-overlay dalı oluşturulur ve yalnız onaylı server-switch commit’leri taşınır.
7. Overlay yeniden full gate’ten geçer. Deploy yalnız `--branch <dal> --expected-sha <tam-sha>`
   ile yapılır.
8. Deploy sonunda repo HEAD, `deployed-sha` ve backend/worker/frontend image ID manifesti aynı
   SHA’yı göstermelidir.

`main` varsayılmaz. Thumbnail, exit 0 veya dosya envanteri release kanıtı değildir; tam log ve
gerçek runtime kontrolleri saklanır.

## 5. Güvenli mimari hedefi

Hostinger hedefinin yönetim kullanıcısı `nerythdeploy`, checkout yolu
`/home/nerythdeploy/neryth`, state yolu `/home/nerythdeploy/.local/state/neryth` olarak sabittir.
Eski DataHost kaynakta `/home/kaan/neryth` yalnız source/rollback yolu olarak korunur; iki hostun
kullanıcı veya state yolu birbirinin yerine kullanılmaz.

```text
Internet
  -> Cloudflare (DNS/WAF/TLS edge)
  -> Caddy :80/:443
       -> frontend
       -> backend /api + websocket

Docker internal network only
  -> PostgreSQL 16 + pgvector
  -> Redis 7
  -> backend
  -> worker

External private services
  -> B2 app bucket: manuals + maintenance photos
  -> B2 backup bucket: encrypted dump + base backup + WAL + signed manifests
  -> SMTP/SendGrid: transactional submission
  -> SendGrid signed event webhook: delivery feedback
  -> Sentry and independent uptime service
```

PostgreSQL owner credential yalnız migration/backup operasyonunda bulunur. Backend ve worker
least-privilege `APP_DB_USER` kullanır. DB, Redis ve worker host portu yayınlamaz.

## 6. Aşama A — Envanter, sırlar ve provider politikaları

### 6.1 Sır ayrımı

Şunlar benzersiz ve parola kasasında olmalıdır:

- `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `REDIS_PASSWORD`;
- `JWT_SECRET`, `ADMIN_JWT_SECRET`, `ADMIN_SESSION_HMAC_SECRET`, `SIGNED_URL_SECRET`;
- genel SMTP parolası ve `SENDGRID_INVITATION_SMTP_API_KEY`;
- SendGrid current/previous webhook public key ve current/previous correlation secret;
- app bucket S3/B2 key’i ile backup bucket rclone key’i;
- GPG encryption recipient/subkey ve signing fingerprint;
- Cloudflare DNS/purge token’ları, Turnstile secret, OpenAI key, Sentry DSN.

Startup kontrolü JWT/admin/webhook/correlation/SMTP/SendGrid sırlarının birbirine eşit olmasını
reddeder. Gerçek sırlar `.env.production.example`a yazılmaz. `.env` owner-only `0600`dır.

### 6.2 B2 ayrımı

`S3_BUCKET` uygulama dosyaları, `B2_BUCKET` kurtarma setleri içindir; aynı bucket veya key
kullanılmaz. Backup key’in exact capability allowlist’i:

`listBuckets`, `listFiles`, `readFiles`, `writeFiles`, `readBucketRetentions`,
`readBucketEncryption`.

Delete ve bucket-policy mutation yetkisi yoktur. “Write-only” tanımı kullanılmaz; restore ve
policy read-back için list/read gerekir. Backup bucket `allPrivate`, SSE-B2 AES-256, Object Lock
ve `db/`, `uploads/`, `manifests/` lifecycle kapsamını sağlamazsa upload fail-closed olur.

Uygulama bucket key’i yalnız `deleteFiles`, `listBuckets`, `listFiles`,
`readBucketEncryption`, `readFiles`, `writeFiles` yetkilerine ve yalnız exact `S3_BUCKET`a
sahiptir; name-prefix kısıtı boş olmalıdır. `scripts/verify-app-storage.sh --verify` Backblaze
authorization ve bucket read-back ile bu allowlist’i, `allPrivate`, S3 desteği, SSE-B2 AES-256 ve
provider’ın döndürdüğü exact HTTPS S3 endpoint’ini salt-okunur doğrular. Sonuç sır içermeyen,
release SHA’ya bağlı owner-only bir evidence dosyasıdır. Bu kanıt olmadan protected-media
migrasyonu, ilk deploy veya DNS gate’i açılamaz.

### 6.3 Mail DNS ve adresler

- From, Reply-To ve envelope-from ayrı ve açıkça tanımlanır.
- SPF yalnız gerçek sağlayıcıları authorize eder.
- DKIM SendGrid/SMTP panelinden read-back doğrulanır.
- DMARC önce raporlama, kanıt sonrası enforcement politikasına alınır.
- Webhook yalnız native SendGrid signed endpoint’e gider:
  `/api/v1/email-delivery/providers/sendgrid`.
- Generic HMAC adapter üretimde kapalı kalır.

## 7. Aşama B — Boş host bootstrap ve deploy

1. Trusted, exact release SHA checkout'undan `scripts/bootstrap-host.sh` ve source ettiği
   `scripts/lib/bootstrap-ssh-confirmation.sh` birlikte aktarılır; targetta ikisinin SHA-256
   manifest read-back'i geçmeden bootstrap çalıştırılmaz.
2. Host envanteri root-owned `0600` JSON'dur. Root dry-run OS, CPU/RAM/root disk, ağ arayüzü,
   effective SSH port ve hostname'i salt-okunur JSON receipt'te gösterir; non-root local dry-run
   yalnız inventory JSON doğrulamasıdır.
3. Açık onaydan sonra ilk `--apply` state marker/lock, hostname, gerekli paketler, yönetim
   kullanıcısı/public key ve SSH confirmation challenge/helper'ını kurar; beklenen
   `SSH_ACCESS_CONFIRMATION_REQUIRED` ile exit `10` dönmesi gereken iki-aşamalı duraktır.
   Inventory `sshPort` değeri phase-1’den önce mevcut effective `sshd -T` portlarından biri olmalıdır;
   bootstrap port taşıma işlemi yapmaz.
4. Mevcut ayrıcalıklı oturum açık tutulurken farklı terminalde deploy user ile TTY/public-key SSH
   oturumu açılır ve `/usr/local/sbin/neryth-confirm-ssh-access` çalıştırılır. Inventory SHA +
   tek-kullanımlık challenge + hedef SSH portu + inventory’de izinli kaynak CIDR + exact başarılı
   `sshd` journal kaydı 30 dakika içinde eşleşmelidir; local IP/port receipt’e yazılır.
5. Aynı inventory ile `--apply --confirm-ssh-access` ancak bu kanıttan ve yeni action-time onaydan
   sonra çalışır. Bundan önce sudoers policy, deploy Docker üyeliği, Root SSH, password auth,
   forwarding ve firewall değiştirilmez.
6. İkinci phase önce root-owned `0440` NOPASSWD sudoers policy'yi `visudo -cf` ve deploy user
   altında `sudo -n true` ile doğrular. Docker üyeliği root-equivalent olduğundan bu usable
   privileged path olmadan root SSH kapatılamaz. Sonra Root SSH, password auth ve `DisableForwarding`
   dahil tüm SSH forwarding yolları kapatılır; baseline `sshd -T` ve `sudo -n true` read-back'iyle
   owner yönetim hesabını tekrar doğrular.
7. UFW/nftables default deny; SSH izinli kaynakla sınırlandırılır; 80/443 açık olur.
8. Docker `DOCKER-USER` zinciri uygulanır; dış port scan yalnız izinli üç portu görür.
9. Unattended upgrades, chrony/systemd time sync, journald/logrotate ve systemd timer’lar doğrulanır.
10. Boş host ilk deploy’u yalnız state marker, prod DB ve Neryth container olmadığını kanıtlayan
    fail-closed kontrolle yapar. Inherited `DOCKER_HOST`/`DOCKER_CONTEXT`/`DOCKER_CONFIG` ve
    `COMPOSE_*` routing değişkenleri reddedilir; Compose project kimliği checkout’tan kanonik üretilir.
   `deploy.sh --bootstrap-empty-host` ile yapılır.
11. PostgreSQL ve WAL init image'i aynı immutable
   `pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337`
   manifestine sabitlenir. Rol/bootstrap, migration, `vector`/`pgcrypto` extension ve 1536-boyutlu
   vector probe owner-only one-off container'da çalışır; demo seed kesinlikle çalışmaz.
   Eski source PostgreSQL 15 ise yerinde major upgrade yapılmaz: yalnız final-capture penceresinde
   `NERYTH_SOURCE_PG15_COMPAT_MODE=final-capture` ve immutable
   `ankane/pgvector@sha256:d3a9d8ac27bb7e05e333ef25b634d2625adaa85336ab729954b9e94859bf6fa7`
   birlikte kabul edilir. WAL contract aynı kalır; son signed PG15 dump hedef PG16'ya ileri-yönlü
   restore edilir. Bu compatibility modu empty-host/target bootstrap'ta fail-closed reddedilir.
12. İlk platform admin CLI’si yalnız boş control plane’de, credential’ı stdin/env-file üzerinden
    alarak çalışır. İkinci bootstrap ve concurrent yarış reddedilir. İlk login passkey/recovery
    enrollment tamamlanmadan privileged session açılamaz.

Bootstrap idempotenttir ancak yanlış host/path, eksik envanter veya var olan prod state gördüğünde
durur. Script’in varlığı uygulanmış host güvenliği kanıtı sayılmaz; dış scan zorunludur.
Server switch cutover’ında ilk-admin CLI restore öncesinde çalıştırılmaz; kaynak admin, passkey ve
recovery kayıtları final DB setinden taşınır. Restore sonrası beklenmedik boş control plane NO-GO’dur.

## 8. Aşama C — Uygulama kimliği ve hesap yaşam döngüsü

### 8.1 Login

- Ortak `app.neryth.com` login’i normalize edilmiş `organization`/subdomain kodu ister.
- Tenant subdomain’inde organizasyon hosttan türetilir; body çelişirse generic auth hatası döner.
- Tenantless `findFirst` veya “en son oluşturulan kullanıcı” fallback’i yoktur.
- Aynı email/username farklı tenantlarda bulunsa bile keyfi tenant seçilemez.
- Turnstile action `user-login`, lockout, constant-time yaklaşım ve row-locked session creation korunur.
- Inactive/deleted/suspended company veya kullanıcı generic biçimde reddedilir.

### 8.2 Forgot/reset/change password

- Ortak host forgot-password için email + organization ister; tenant host organization’ı türetir.
- Geçersiz organization, olmayan hesap, complaint suppression ve queue hatası aynı 200 body’yi
  en az 800 ms’de döndürür.
- Parola politikası her yerde 8–128 karakter, en az bir büyük, küçük ve rakamdır.
- Change-password current password’ü doğrular; yeni parola current ile aynıysa
  `PASSWORD_REUSE_NOT_ALLOWED` döner.
- Başarılı change/reset tüm refresh token ve device session’ları revoke eder.
- Reset/verification token’ı tek kullanımlı, tenant-bound ve expiry-bound’dur; replay reddedilir.

### 8.3 Kayıt, kullanıcı ve personel

- `POST /api/register` kısa, side-effect üretmeyen `403 REGISTRATION_DISABLED` döndürür.
- Kullanıcı/personel hesabı yalnız exact tenant `ADMIN` tarafından `POST /api/tenant-access` ile
  oluşturulur; rol, rank, facility ve part atamaları aynı tenant transaction’ında doğrulanır.
- `SUPER_ADMIN` atanamaz/görüntülenemez; son active ADMIN devre dışı bırakılamaz.
- `/api/personnel` operasyonel profil için kalır; hesap oluşturma, rol, aktivasyon, email,
  doğrulama ve password mutasyonları `FIELD_MOVED_TO_TENANT_ACCESS` ile reddedilir.

### 8.4 Zorunlu kimlik kabul matrisi

| Akış | Pozitif kontrol | Negatif/edge kontrol |
|---|---|---|
| Ortak host login | organization + doğru parola | eksik/yanlış organization, cross-tenant duplicate |
| Tenant host login | hosttan doğru tenant | çelişkili body organization |
| Forgot password | gerçek mail queue | unknown/suppressed/queue failure aynı body ve süre |
| Email verification | invitation consume + setup token | expired ve replay |
| İlk parola | policy uyumlu set | weak/>128 ve reused setup |
| Üye girişi | yeni parola ile login | eski/yanlış parola ve lockout |
| Parola değiştirme | revoke sonrası yeni login | current yanlış, aynı parola, eski session |
| Parola sıfırlama | delivery + token consume | expired/replay, eski parola/session |
| Kullanıcı oluşturma | tenant-access create + audit | quota, duplicate, role/rank/facility ihlali |
| Kayıt olma | invite-only UI | direct `/register` side-effect yok |
| Personel kaydı | tenant-access üzerinden | legacy personnel create reddi |

## 9. Aşama D — Mail gönderimi ve feedback

### 9.1 Gönderim

- Genel transactional SMTP ile invitation SendGrid credential ayrıdır.
- Accepted internal EMAIL aileleri: tenant invitation; password reset/device deletion dahil security;
  procurement notifications. Unknown aile fail-closed ve mixed-stream signal üretir.
- Her outbox teslimi exact tenant/outbox/recipient correlation HMAC ve durable Message-ID taşır.
- SMTP acceptance teslim edildi demek değildir; yalnız `SMTP_ACCEPTED` durumudur.

### 9.2 SendGrid Event Webhook

- Raw body değiştirilmeden ECDSA P-256 public key ile doğrulanır.
- Timestamp bounded; encoding/type/size limitleri fail-closed’dur.
- Correlation exact tenant/outbox/email kaydını çözmeden event kabul edilmez.
- Duplicate idempotent, conflicting duplicate quarantine; out-of-order monotonic state’i bozmaz.
- Bounce/drop/deferred/complaint metriği bütün accepted transactional ailelerde gözlenir.
- Invitation complaint sender’ı fail-closed kapatabilir; callback horizon veya Message-ID reddedilmiş
  bir event bu sinyali üretemez.
- Complaint recipient suppression kalıcıdır; recovery explicit operator kararı ister.
- `SUBMISSION_UNKNOWN` otomatik resend olmaz; reconcile kararı gerekir.

### 9.3 Canlı mail kabulü

`scripts/commission-identity-email.mjs` üç fazda çalışır:

1. `provision`: registration kapalı, legacy personnel reddi, tenant-access create ve unknown-user
   forgot-password anti-enumeration;
2. `activate`: gerçek inbox invitation token’ı, verification replay, ilk login, current/reuse/change
   password, eski parola reddi ve reset mail dispatch;
3. `reset`: gerçek inbox reset token’ı, replay reddi ve yeni parola login.

DNS cutover öncesinde bu script doğrudan public URL'ye gönderilmez. Her faz ayrı
`run-server-switch-candidate-gate.sh --apply --commission-only
--commission-identity-email-phase <phase>` çağrısıyla çalışır; wrapper exact candidate manifest/SHA,
pinned target IP, `app.neryth.com` SNI/Host, TLS peer, fresh origin attestation ve faza özgü
`RUN_SERVER_SWITCH_COMMISSIONING:<sha>:<phase>` onayını zorunlu tutar. Public live mod, bu üç
candidate binding'i birlikte almadan ağ isteği yapmaz. Her fazdan sonra exception başarı/hata/sinyal
durumunda kaldırılır; no-header/wrong-header direct-origin abort ve Cloudflare health tekrar kanıtlanır.
Faza özgü imzalı revocation evidence, commissioning JSON'un exact SHA-256 digest'ini taşır; canonical
100VU receipt/revocation dosyalarıyla aynı adı kullanmaz.

Blocked modda normal job queue ve worker tüketicileri quiesced kalır. Wrapper `provision` ve `activate`
sonrasında yalnız exact tenant, recipient, event ve güncel one-time intent'e bağlı tek EMAIL outbox
satırını atomik claim eden commissioning dispatcher'ını çalıştırır; broad tenant drain veya normal queue
bootstrap yasaktır. Dispatch exact deploy lock'u, release SHA'sı ve üç image digest'i altında iki kez
doğrulanır; reset maili SMTP öncesi provider-state kilidinden tekrar geçer. `reset` fazı e-posta göndermez,
`not-required` receipt üretir. Her fazın PII içermeyen owner-only dispatch receipt digest'i imzalı origin
revocation evidence'ına bağlanır; provider readiness'in tekrar false/disabled read-back'i veya geçici input
cleanup kanıtı yoksa faz fail-closed kalır.

Token/parolalar yalnız environment/stdin kaynağından gelir ve kanıta yazılmaz. Final evidence için
inbox, spam-folder dışı teslim, SPF, DKIM, DMARC ve SendGrid feedback assertion’ları `pass` olmalı;
`COMMISSION_REQUIRE_MANUAL_ASSERTIONS=true` kullanılır.
Canlı login kontrolleri tek bir Turnstile token’ını tekrar kullanmaz. Her login için tarayıcıdan yeni
üretilmiş token, owner-only `COMMISSION_TURNSTILE_TOKENS_FILE` içindeki ayrı satırdan tüketilir;
duplicate token ve eski `COMMISSION_TURNSTILE_TOKEN` girişi fail-closed reddedilir. Canlı `reset`
fazı manual assertion’ların tamamı zorunlu ve `pass` değilse başlamaz.

## 10. Aşama E — Korumalı dosyalar

- Maintenance photo Sharp ile memory’de doğrulanır/sıkıştırılır; opaque `companyId/category/...`
  key ile object storage’a yazılır.
- Manual upload memory/quarantine akışında extension + declared MIME + magic-byte kontrolünden geçer.
- API object key döndürmez. Download, tenant/facility parent auth sonrasında private/no-store stream’dir.
- Okumalar hem local hem S3 provider’da byte-bounded’dur; traversal/symlink ve oversized stream reddedilir.
- DB write başarısızsa yazılan bütün object’ler compensate edilir.
- Delete önce resource row + durable deletion outbox’ı aynı DB transaction’ında commit eder; provider
  delete hata verirse 202 pending döner ve worker exponential retry yapar.
- Outbox tenant-scoped, object key exact company prefix’e bağlıdır. Commit sonrası hızlandırma hatası
  client’a yanlış 500 üretemez.
- RAG worker object storage’dan bounded read yapar; local-path legacy fallback yoktur.

## 11. Aşama F — Backup, WAL ve PITR

### 11.1 Nightly logical set

`scripts/backup.sh` DB dump + gerekli upload setini local owner-only üretir, parse eder, GPG ile
encrypt eder, canonical manifesti exact fingerprint ile imzalar. Ciphertext ve manifestten sonra
detached signature son remote commit marker olarak yazılır. Başarı sonunda `last-backup.json`
freshness marker atomik yazılır.

### 11.2 Saatlik WAL ve fiziksel base

- PostgreSQL 16 `archive_mode=on`; completed WAL private spool’a kopyalanır.
- `scripts/wal-archive.sh --archive` en az saatte bir `pg_switch_wal()` yapar, her segmenti encrypt,
  hash, sign eder ve signature-last immutable B2 commit yapar.
- Remote commit olmadan plaintext spool segmenti silinmez.
- `last-wal-archive.json` yaşı 3.900 saniyeyi geçerse monitor fail eder. Böylece RPO ≤ 1 saat.
- `scripts/pitr-base-backup.sh` düzenli physical base, system identifier/timeline/start-end LSN/WAL
  sınırlarını signed manifestte tutar.
- Base-backup sonrası WAL convergence toplam 900 saniyelik monoton sınırla çalışır; her
  `wal-archive.sh` çağrısı yalnız kalan süreyle hard-timeout altında koşturulur. Tek bir yavaş B2/rclone
  çağrısı bu sınırı aşarsa base commit edilmez ve shared backup lock fail-closed bırakılır.

### 11.3 PITR drill

`scripts/pitr-drill.sh` exact signed base ve gereken signed WAL zincirini indirir; pinned GPG
fingerprint, hash, boyut, target UTC ve zincir erişimini doğrular. Restore yalnız disposable
PostgreSQL 16/pgvector container/network’üne yapılır. Şunlar geçmeden drill PASS değildir:

- recovery hedef zamanda promote;
- Prisma migration tablosu;
- `vector` extension ve distance query;
- company/user/facility/work-order kritik sayımları;
- release backend image’iyle `/api/health/ready` application smoke;
- ölçülen süre `< 14.400 saniye`.

Provider credential veya image digest yoksa dry-run dışında fail-closed olur. Üretim DB’sine restore
yapmaz. Aylık drill ve her altyapı değişikliği sonrası ek drill zorunludur.

## 12. Aşama G — İzleme ve uyarı

`scripts/monitor.sh` beş dakikada bir şu kontrolleri birlikte yapar:

- exact deployed SHA ve backend/worker/frontend image digest manifesti;
- DB, Redis, backend, worker, frontend container health;
- API readiness, SPA shell/asset, service worker cache policy ve landing;
- disk, available memory ve TLS bitiş süresi;
- BullMQ waiting/failed/oldest-job lag;
- SendGrid monitor ready/freshness;
- nightly off-site backup ve WAL marker yaşı;
- Sentry Cron lifecycle check-in (`in_progress` ardından `ok` veya `error`);
- bütün kontroller geçince bağımsız uptime heartbeat.

Hata halinde owner-only log yazılır ve local mail transport üzerinden `ALERT_EMAIL_TO`ya bildirim
gönderilir. Üretim değeri `support.neryth@gmail.com`dır ancak adres kodda hardcode değildir.
`ALERT_EMAIL_REQUIRED`, `SENTRY_CRON_MONITOR_REQUIRED` ve `INDEPENDENT_UPTIME_REQUIRED` production’da
`true` olmalıdır. Test alarmı gerçek inbox/telefon kanalına ulaşmadan NO-GO’dur.

Production recurring job’larının tek sahibi `NERYTH_SCHEDULE_OWNER=systemd`dır. Monitor, WAL,
logical backup ve PITR base timer’larının dördü birlikte enabled/active doğrulanmadan legacy Neryth
cron satırları kaldırılmış sayılmaz; cron ve systemd mixed ownership fail-closed’dur. Geçiş sırası
installer dry-run → action-time onay → legacy cron kaldırma → installer apply → dört timer read-back
şeklindedir.

Server-switch target hazırlığında bu final sahiplik adımı erkenden uygulanmaz. Exact-SHA
`deploy.sh --prepare-server-switch-target`, dört timer'ı `loaded+enabled+inactive`, dört service'i
inactive ister; monitor/shared-backup-PITR/WAL lock'larını release manifesti ve deployed marker commit
boyunca exclusive tutar. Reset/restore'dan sonra önce manuel WAL+monitor kanıtı alınır ve yalnız bu iki
timer T0 gözlemi için başlatılır. Logical backup/PITR timer'ları ilk write canary ve forward validation
green olduktan sonra canonical installer ile aktive edilir.

## 13. Aşama H — Kalite, güvenlik ve yük kapıları

Exact release SHA üzerinde temiz dependency install sonrası:

```bash
# backend
cd backend
npx tsc --noEmit
npm run build
npm run lint
npm test

# frontend
cd ../frontend
npm run build
npm run lint
npm test

# repository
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

`stress-test/scripts/07-release-100vu.js` production-built backend/DB’ye karşı beş dakikalık guarded
yerel regresyon zarfıdır; kapasite veya SLA kanıtı diye sunulmaz. Ayrı
`stress-test/scripts/08-server-switch-candidate-100vu.js` profili DNS değişmeden exact aday IP’ye
HTTPS hostname/Host override ile tam 100 VU ve 30 dakika koşar. Bu dış soak Caddy/static teslimi ve
global rate-limit’i delmeden seyrek DB-readiness yolunu ölçer; aynı koşuda üç taze VIEWER token’ıyla
cross-tenant work-order `404`, same-tenant foreign-facility work-order `403` ve admin API-key yolu
`403` negatif probe’ları yapılır. Böylece dış soak business-transaction kapasitesi diye abartılmaz;
authenticated iş yükü kanıtı guarded yerel profil, E2E ve commissioning ile birlikte değerlendirilir.

Dış aday gate’inde p95 `<400 ms`, HTTP/uygulama hata oranı `<%0,5`, `429=0`, dropped iteration `=0`
ve isolation/RBAC hata toleransı `0`dır. Yük boyunca en az 118 read-only host örneği toplanır; CPU
load/core `<0,85`, host memory `<%85`, disk `<%80`, container memory `<%80` kalır. Exact release SHA,
backend/worker/frontend image ID’leri, target IP, Host override, süre, metrikler ve sanitized hostile
sonuçları pinned GPG fingerprint ile imzalı receipt’e girer. Candidate çalışmadan önce canonical
`server-switch-recovery-key-revocation-<set-id>.json` + `.sha256` targetta canlı read-back edilir ve
digest/key inventory signed candidate receipt'e bağlanır. Test biter bitmez transient origin CIDR+
attestation targettan kaldırılır; direct-origin no-header/wrong-header abort ve Cloudflare health
kanıtını taşıyan `candidate-origin-revocation-<sha>.json` + `.asc` üretilir. Taze candidate receipt,
direct-origin revocation evidence ve iki detached imza `verify-server-switch-candidate-receipt.sh`
ile tekrar doğrulanmadan DNS fazı **NO-GO**dur.
DB-backed opt-in testler gerçek PostgreSQL 16/pgvector disposable DB’de çalışır.

Her task bağımsız spec ve code review alır. Critical/Important bulgu kapanmadan entegrasyon olmaz.
Final branch security review ve hardened quality gate de ayrıca geçer.

## 14. Cutover öncesi prova

Geçişten en az 24 saat önce aynı SHA ve immutable image’larla tam prova yapılır:

1. Host bootstrap dry-run ve tekrarlı apply idempotency.
2. Empty-host deploy, migration, initial admin bootstrap/passkey.
3. İki tenant ve altı rol; cross-tenant/facility hostile test.
4. Üç fazlı kimlik/mail commissioning ve signed webhook feedback.
5. Photo/manual upload/download/delete/RAG.
6. Backup, WAL freshness ve disposable PITR drill.
7. Alert failure ve independent uptime success heartbeat.
8. 100 VU profile ve en az 30 dakika soak.
9. Write-block set/unset ve env rollback/signal cleanup.
10. DNS değişmeden, Host header/origin override ile external probe.

Prova kanıtı SHA, image digest, tarih/süre, sanitized event hash ve PASS/FAIL içerir. Secret, token,
parola ve tam email adresi içermez.

## 15. Cutover runbook — Pazar 02:00–04:00 TRT

### T-24 saat

- Değişiklik dondurulur; release SHA ve overlay kayıt altına alınır.
- TTL ve Cloudflare zone/token izinleri read-only doğrulanır.
- Eski ve yeni sistemde backup/PITR/alert/monitor green kanıtı alınır.
- Go/No-Go sahipleri, incident kanalı ve karar saatleri yazılır.

### 01:45–02:00 — Başlangıç

- Mevcut target, release branchinin exact SHA'sına yalnız
  `deploy.sh --prepare-server-switch-target --branch <release-branch> --expected-sha <sha> --skip-backup`
  ile hazırlanır. `PREPARE_SERVER_SWITCH_TARGET:<sha>` ve kullanıcı verisi bulunmadığına dair
  `CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:<sha>` onayları process-scoped olmalıdır. Bu kip public
  monitor/Cloudflare/provider backup/schedule reconcile çalıştırmaz ve timer durumunu değiştirmez.
- Eski **ve** yeni sistem exact release SHA/image digest ile `CUTOVER_WRITE_MODE=blocked` yapılır;
  dışarıdan write/callback 503 ve worker quiescence kanıtlanır. İki host aynı anda enabled olamaz.
- `CUTOVER_CONTROL_PLANE_COMMISSIONING` kaynakta daima `false` kalır. Yalnız restore edilmiş hedefte,
  blocked gözlem için ayrı onayla `true` yapılabilir; bu mod sadece exact admin login/session step-up/
  passkey/recovery endpoint’lerini açar, tenant/business write ve provider callback’lerini açmaz.
- Eski sistem write-freeze anına kadar source of truth kalır; freeze sonrasında hiçbir business write
  kabul etmez ve pre-write rollback kararı verilene kadar blocked kalır.
- Her iki origin bağımsız kontrol edilir; açık incident/queue backlog olmamalı.
- Eski hostta `server-switch-db-transfer.sh --capture-source` action-time onayla çalışır: final signed
  backup öncesi legacy protected media’yı shared private object storage’a idempotent taşır (local
  plaintext silinmez), app DB bağlantılarını sıfırlar; owner transaction ile tenant/admin access
  epoch’larını yükseltip refresh/device/admin session’larını kapatır. Ardından off-site `predeploy`
  backup, WAL commit, sabit kritik sayımlar + insert/update/delete sayaçları ve yalnız bounded
  sayaçlar/epoch hash’i taşıyan signed source checkpoint üretir. Bu sayede eski origin pre-write
  rollbackte medya açısından da tamdır; restore edilen hedefte eski oturumlar kullanılamaz.
- Signed checkpoint targeta güvenli kanaldan aktarılır. Target, "zaten boş" kabulü yapmadan önce
  `server-switch-db-transfer.sh --reset-target` dry-run + exact action-time token ile monitor/WAL ve
  writer'ları durdurur, encrypted pre-reset snapshot alır, DB drop/create+migrate yapar, migration-seeded
  provider state dahil bütün domain tablolarını sıfırlar ve canonical target-reset receipt üretir.
  Reset başarı/hatasında writer ve schedule'lar stopped kalır. Ayrı destructive-restore onayıyla
  `server-switch-db-transfer.sh --restore-target` çalışır: exact manifest/cipher doğrulama, taze reset+
  boş-target guard (bütün domain tabloları + uploads volume + Redis), pg_restore, Prisma migration, legacy
  protected-media object-storage migration, extension,
  source↔target sayım, sıfır aktif refresh/device/admin session + access epoch ve application readiness
  kanıtı tamamlanır. Her iki modun dry-run’ı ortak read-only preflight’i gerçekten çalıştırır; üretilen
  input-digest token’ı apply sırasında mutation’dan hemen önce aynı girdilerle yeniden doğrulanır.
- Restore targetta release private key kullanmaz; canonical **imzasız** target evidence v4 + `.sha256`
  üretir. V4 source checkpoint+backup manifest digest'lerini, source/target SHA'larını ve exact external
  `RELEASE_EVIDENCE` fingerprint requirement'ını bağlar. Trusted workstation sidecar'ı read-back edip
  JSON'u local RELEASE key'le detached imzalar, exact-one `VALIDSIG` doğrular ve yalnız `.asc` sibling'i
  targeta geri yollar. Bu external imza oluşmadan DNS fazı NO-GO’dur; target blocked kalır.
- External v4 imza sonrası, candidate/DNS'den önce target `.env` distinct target backup signer'a geçirilir.
  Targetta source backup signer'ın yalnız public key'i bulunması beklenen güvenli durumdur;
  `revoke-server-switch-recovery-keys.sh` varsa beklenmedik source signer secret component'lerini ve JIT
  recovery/decrypt secret'ını siler. Public key'leri, distinct target backup signer secret'ını ve RELEASE
  public-only durumunu canlı doğrular; receipt source secret `before` ve `remaining=0` sayılarını bağlar.
  Canonical revocation receipt + `.sha256` yoksa veya kısmi silme olduysa writer stopped kalır ve cutover
  NO-GO'dur.
- Son 24 saat içinde, restore ve recovery-key revocation sonrasında üretilmiş signed external-candidate
  receipt + signed direct-origin revocation exact target IP/SHA ve üç runtime image ID’si için yeniden
  doğrulanmadan Cloudflare mutation onayı istenmez.
- Candidate, verifier, target attester, DNS rollback ve write-mode/source-reactivation Docker okumaları
  yalnız `default` context + `unix:///var/run/docker.sock` + `SkipTLSVerify=false` canlı metadata'sıyla
  çalışır. Ambient Docker/Compose değişkeni, kalıcı remote context veya farklı endpoint görülürse kanıt
  üretilmeden fail-closed olunur.

### Candidate/JIT gate sonrası — exact DNS origin değişimi

- `cloudflare-server-switch-dns.sh` yalnız `neryth.com`, `www.neryth.com`, `app.neryth.com` ve
  `admin.neryth.com` proxied A/TTL Auto kayıtlarını exact record ID+before-value CAS ile yeni IP’ye
  çevirir. Dry-run inventory/15 dakikalık action token exact target SHA/IP, signed candidate ve signed
  direct-origin revocation digest'lerine bağlıdır; herhangi bir drift/kısmi apply fail-closed rollback
  dener. CNAME/TXT/MX/CAA mutation kapsam dışıdır.
- Apply full Cloudflare read-back + authoritative/public DNS evidence sonrası **imzasız** canonical
  receipt + `.sha256` üretir. Receipt yalnız trusted workstation'daki local RELEASE private key'le
  detached imzalanır; provider prosesine release private key verilmez. Exact-one `VALIDSIG` read-back
  tamamlanınca bu an `T0` olarak yazılır. Cutover receipt'inde rollback-only `targetBlockedBindings`
  üç alanı da exact boş olur; dolu binding veya rollback attestation argümanı fail-close edilir.
  Gerekiyorsa cache purge ayrı scoped token/onayla yapılır.
- Farklı ağlardan DNS/TLS/landing/SPA/API/worker doğrulanır.
- Write istekleri canonical 503 `CUTOVER_WRITES_BLOCKED` dönmeye devam etmelidir.

### T0–T0+60 dakika — blocked gözlem

- `attest-server-switch-post-dns-soak.sh`, signed DNS receipt doğrulama anını T0 alarak en az 3600
  saniye çalışır. En fazla 60 saniye aralıkla target runtime/blocked/image/marker/reservation,
  candidate-origin revocation, fresh monitor, Cloudflare health ve exact dört proxied A kaydını tekrar
  okur; sample gap 120 saniyeyi aşamaz. PASS JSON + detached imza exact DNS/candidate/commissioning
  digestlerini bağlamadan write-enable kanıtı oluşmaz.
- Login read/session bootstrap, tenant çözümü ve health kontrolleri yapılır.
- Signed SendGrid callback 503 retry davranışı ve provider backlog gözlenir.
- SHA/image digest, DB/Redis/worker/frontend, queue, cert, disk/memory, Sentry ve uptime green olur.
- Kimlik/mail commissioning’in destructive olmayan adımları ve iki-tenant isolation smoke tamamlanır.

Bu 60 dakikada yeni sistem business write kabul etmez; eski sistem de blocked kalır. Pre-write rollback
gerekirse önce targetın exact SHA/IP/image, blocked, origin-revoked ve canonical
`server-switch-write-boundary-crossed.json` marker-absence ve `targetWriteBoundary=not-crossed`
durumu target deploy lock altında owner-only `0400`
`server-switch-prewrite-rollback-reservation.json` atomik yayımlanarak signed pre-DNS attestation A ile
kanıtlanır. DNS rollback dry-run/apply bu A kanıtı + imzasını ve canlı target read-back'ini zorunlu
alarak canonical dört-record CAS receipt'i üretir; reservation path/nonce/SHA/time/host-identity tuple'ı
inventory ve receipt'e bağlanır, receipt external local RELEASE key'le imzalanır. Rezervasyon varken
target write-enable her durumda fail-closed olur. DNS dönüşünden sonra fresh signed post-DNS attestation
B aynı kalıcı rezervasyonu yeniden bağlar; source yalnız bu B kanıtı ve
signed DNS receipt ile
`reactivate-server-switch-source.sh --prepare` → local signed host-bound authorization → `--dry-run`
→ fresh tokenlı `--apply` zinciriyle açılır. Apply source writer mutasyonundan hemen önce ve worker
başladıktan sonra pinned SSH ile aynı rezervasyonu canlı okur; rezervasyon target decommission/reconciliation
tamamlanana dek silinmez. Script dışı `.env` veya genel write-mode enable bypass'ı
yasaktır. Eski ve yeni origin hiçbir anda eşzamanlı write kabul etmez.
Blocked gözlem bitince hedefteki commissioning bayrağı `false` yapılır ve dışarıdan tekrar read-back
edilir; write-mode enable kararı bundan sonra alınır.

60 dakikalık signed soak PASS olduktan ve bütün GO sahipleri hazırlandıktan sonra trusted workstation
son action-time gate'ini üretir:

```bash
./scripts/attest-server-switch-write-activation.sh \
  --expected-sha <tam-sha> --target-ip <candidate-ip> \
  --ssh-alias neryth-candidate \
  --post-dns-soak <absolute-post-dns-soak.json> \
  --post-dns-soak-signature <absolute-post-dns-soak.json.asc> \
  --token-env-file <absolute-cloudflare-token.env> \
  --output <absolute-write-activation-fresh-run-id.json>
```

Attester signed soak'ı yeniden doğrular; Cloudflare API'de exact dört sabit A record ID/name,
target IP, `proxied=true`, `ttl=1` inventory'sini ve pinned SSH/deploy lock altında target
SHA/IP/host identity/images, blocked mode, commissioning=false, candidate exception revocation,
write-boundary marker ve rollback reservation yokluğunu yeniden okur. Rastgele 64-hex nonce'lu local
RELEASE-signed kanıtı owner-only üretir ve yalnız attestation+detached imzayı SSH stdin ile canonical
`server-switch-write-activation-evidence/` target dizinine aktarır. Cloudflare tokenı ve RELEASE private
key targeta gönderilmez. Target runtime örneği önce, Cloudflare inventory en son ve 10 saniye total
deadline ile alınır; provider read-back tamamlanma zamanı signed `sampledAt/observedAt` olur ve target
örneği bu ana göre en fazla 15 saniye eski kabul edilir. Snapshot tam 60 saniye geçerlidir;
dry-run+apply bu pencere içinde bitmelidir.
Snapshot apply'den önce expire olursa canonical hedef körlemesine silinmez: attester target deploy lock
altında eski RELEASE imzasını, owner-only dosya sözleşmesini ve expiry'yi doğrular; exact nonce'a bağlı
`server-switch-write-activation-expired-<nonce>/` audit dizinine atomik/no-clobber taşır ve ancak sonra
fresh nonce yayınlar. Canlı veya doğrulanamayan canonical kanıt yeni snapshot üretimini fail-closed keser.

Enable scripti deploy ile aynı lock’u alır ve release manifestindeki immutable backend/worker image
ID’lerini override olarak kullanır. Caddy önce durdurulur; backend exact identity/health/mode kontrolleri
geçmeden worker başlatılmaz. Worker başlamadan hemen önce owner-only `0400` canonical
`server-switch-write-boundary-crossed.json` one-way marker'ı atomik/non-overwriting yayımlanır. Bu marker
post-write sınırıdır ve sonraki blocked geçişiyle silinmez; worker start başarısız olsa bile pre-write
rollback artık yasaktır. Worker green ve tüm identity kanıtı exact olmadan Caddy açılmaz. Bu sınırdan
sonraki hata otomatik rollback yapılamaz, public edge fenced tutularak forward-fix edilir.

### T0+60 dakika — Yazma açma kararı

Tüm gate sahipleri GO vermeden aşağıdaki komut çalışmaz:

```bash
./scripts/set-cutover-write-mode.sh --dry-run \
  --mode enabled --expected-sha <tam-sha> --target-ip <candidate-ip> \
  --target-restore-evidence <absolute-target-v4.json> \
  --target-restore-signature <absolute-target-v4.json.asc> \
  --candidate-receipt <absolute-candidate.json> \
  --candidate-signature <absolute-candidate.json.asc> \
  --candidate-revocation-evidence <absolute-origin-revocation.json> \
  --candidate-revocation-signature <absolute-origin-revocation.json.asc> \
  --cloudflare-dns-receipt <absolute-cutover-dns.json> \
  --cloudflare-dns-signature <absolute-cutover-dns.json.asc> \
  --post-dns-soak-attestation <absolute-post-dns-soak.json> \
  --post-dns-soak-signature <absolute-post-dns-soak.json.asc>

# Dry-run makbuzu incelenip o anda açık onay verildikten sonra:
./scripts/set-cutover-write-mode.sh --apply \
  --mode enabled --expected-sha <tam-sha> --target-ip <candidate-ip> \
  --target-restore-evidence <absolute-target-v4.json> \
  --target-restore-signature <absolute-target-v4.json.asc> \
  --candidate-receipt <absolute-candidate.json> \
  --candidate-signature <absolute-candidate.json.asc> \
  --candidate-revocation-evidence <absolute-origin-revocation.json> \
  --candidate-revocation-signature <absolute-origin-revocation.json.asc> \
  --cloudflare-dns-receipt <absolute-cutover-dns.json> \
  --cloudflare-dns-signature <absolute-cutover-dns.json.asc> \
  --post-dns-soak-attestation <absolute-post-dns-soak.json> \
  --post-dns-soak-signature <absolute-post-dns-soak.json.asc> \
  --approval-token <dry-run-tek-kullanimlik-token>
```

Token yalnız 15 dakika geçerlidir ve SHA, mevcut/hedef kip, `.env`, release manifesti, runtime
image ID’leri, target v4, recovery-key revocation live read-back, üç commissioning fazı, candidate,
direct-origin revocation, signed DNS receipt, tam post-DNS soak ve canonical write-activation
attestation/signature/nonce/expiry digest'lerine bağlıdır; activation gate'in 60 saniyelik süresi approval
tokenın 15 dakikalık süresinden daha baskındır. Apply hemen önce TOCTOU recheck yapar, nonce'u atomik
`server-switch-write-activation-consumed-<nonce>/` audit dizinine taşıyarak tek kullanımlık tüketir ve
consumption marker üretir. Snapshot tüketildikten sonra ilk runtime/env mutasyonundan önce hata olursa
kök neden giderilir ve trusted workstation attester yeni output/run-id ile fresh nonce üretir; consumed
audit dizinleri ve önceki local kanıtlar silinmez, yeniden adlandırılmaz veya overwrite edilmez.
Backend/worker restart, health ve
env atomicity doğrulanır. İlk kontrollü yazma tenant A test iş
emridir; tenant B’den görünmediği kanıtlanır. Sonra gerçek trafik açılır.

Enable sonrası trusted workstation aynı dört Cloudflare record ID/name için exact target IP,
`proxied=true`, `ttl=1` API read-back'ini tekrar tamamlar. Generic health/TLS bu kontrolün yerine geçmez
ve Cloudflare tokenı targeta taşınmaz.

### T0+60 dakika–04:00 — Forward validation

- Tenant-access invitation + gerçek teslim/feedback;
- login, forgot/reset/change password;
- work order write/read, photo/manual/RAG;
- queue drain ve scheduler registration;
- error rate, p95, DB locks/connections ve resource trends izlenir.

Canonical one-way marker'ın worker başlamadan hemen önce yayımlanması **rollback boundary**dir. Bu
noktadan sonra eski origin’e yalnız DNS dönüşü yapılmaz. Karar `forward-fix` veya onaylı veri
uzlaştırmalı disaster recovery’dir.

## 16. GO / NO-GO matrisi

| Gate | GO | NO-GO / aksiyon |
|---|---|---|
| Release identity | SHA + 3 image digest exact | Deploy durur |
| Host security | dış scan yalnız izinli portlar | Cutover ertelenir |
| DB/migration | PG16/vector/migration green | Deploy/cutover durur |
| Tenant/facility | hostile testte sıfır leak | Mutlak NO-GO |
| RBAC | viewer/requester/technician/admin sınırları green | Mutlak NO-GO |
| Registration | direct API 403, side-effect sıfır | NO-GO |
| Identity | login/verify/reset/change/replay matrisi green | NO-GO |
| Mail | gerçek inbox + SPF/DKIM/DMARC + feedback green | NO-GO |
| Storage | private auth + compensation + outbox retry | NO-GO |
| Backup | off-site signed set fresh | NO-GO |
| WAL/PITR | WAL <3900s, drill <4h | NO-GO |
| Monitor/alert | alert ve independent heartbeat teslim | NO-GO |
| Load | p95/error hedefi, kaynak headroom | Kapasite düzelt veya ertele |
| Blocked hour | 60 dakika kritik hata yok | DNS pre-write rollback |

Her NO-GO kayıt altına alınır; “şimdilik geçsin” istisnası yoktur.

## 17. Rollback ve forward recovery

### Pre-write rollback

`CUTOVER_WRITE_MODE=blocked` ve canonical write-boundary marker **absent** iken:

1. Yeni origin’de write mode blocked kalır. `attest-server-switch-target-blocked.sh` DNS mutasyonundan
   hemen önce target deploy lock altında owner-only `0400` durable rollback reservation yayımlar ve
   path/nonce/SHA/time/host-identity tuple'ını pre-DNS attestation A'ya bağlar; marker varsa koşulsuz fail
   eder. Reservation varken target enable yasaktır.
2. `cloudflare-server-switch-dns.sh --direction rollback` dry-run/apply A + detached signature'ı
   zorunlu tüketir, canlı target marker-absence/blocked/origin-revoked/SHA/IP read-back yapar ve exact
   dört-record CAS uygular. Inventory/receipt `targetBlockedBindings` ile A digest'lerini bağlar; unsigned
   receipt + `.sha256` trusted workstation'da RELEASE key'le detached imzalanır.
3. DNS rollback ve receipt imzasından sonra fresh post-DNS attestation B üretilir. A ve B aynı artifact
   değildir; B targetın hâlâ blocked ve boundary marker absent olduğunu ve aynı durable reservation'ın
   değişmeden kaldığını yeniden kanıtlar.
4. Signed DNS receipt ve B source'a owner-only aktarılır. `reactivate-server-switch-source.sh --prepare`
   canonical source host/env/image/procedure-bound authorization üretir; trusted workstation bunu local
   RELEASE key'le imzalar. Source `--dry-run` 15 dakikalık token üretir; `--apply` aynı artifact/digest'le
   backend'i fenced doğrular; source writer mutasyonundan hemen önce pinned target SSH ile exact
   reservation'ı yeniden okur, ardından source worker write-boundary'yi kontrollü geçer ve Caddy öncesi
   reservation persistence'ı tekrar kanıtlar.
5. Yeni sistem log/DB/object kanıtı korunur; failure analysis yapılır. Source ile target hiçbir anda
   eşzamanlı write kabul etmez.

### Post-write olay

Canonical write-boundary marker yayımlandıktan sonra eski sunucu stale kabul edilir. Worker başlamamış,
worker durmuş veya mode tekrar blocked olmuş olsa bile `cloudflare-server-switch-dns.sh --direction
rollback`, target blocked attestation ve source reactivation prosedürü çalıştırılmaz. Seçenekler:

- aynı SHA üzerinde forward-fix;
- yeni sistemin transaction/object/outbox state’ini koruyarak exact image rollback;
- kanıtlanmış PITR noktasına restore ve kontrollü reopen;
- sahibi onaylı, iki yönlü kayıt envanteri ve uzlaştırma.

DNS’i körlemesine eskiye çevirmek split-brain ve veri kaybı üretir; yasaktır. Deploy script’in image
rollback’i de migration veya business write sonrası otomatik “temiz geri dönüş” sayılmaz.

## 18. Yedi günlük gözlem ve emeklilik

Eski sunucu ve Supabase yedi gün read-only/uygulama kapalı tutulur. Bu sürede:

- 5 dakikalık monitor ve 1 dakikalık independent uptime trendi;
- yedi nightly signed off-site set ve saatlik WAL freshness;
- en az bir ek PITR drill;
- mail bounce/complaint/deferred, queue lag, DB/disk/memory trendi;
- test hesapları ve commissioning artefact’larının owner listesi izlenir.

Yedinci gün sonunda ayrı açık onayla eski compute/Supabase kapatılır, eski sırlar döndürülür,
credential backup dosyaları güvenli biçimde kaldırılır ve recovery kanıtı korunur. Bu adım deploy
onayına dahil değildir.

## 19. Kanıt paketi ve sahiplik

| Kanıt | İçerik | Secret politikası |
|---|---|---|
| Release | SHA, branch/overlay, image digest, gate logları | secret yok |
| Host | inventory, bootstrap, firewall, external scan | IP gerektiği kadar; key yok |
| Identity/mail | event hash, status, süre, redacted domain, manual assertions | token/parola/tam adres yok |
| Storage | authorization/compensation/outbox test sonuçları | object key yok |
| Backup/PITR | manifest hash/fingerprint, target, süre, checks | cipher credential yok |
| Cutover | dakika bazlı karar ve gate sahipleri | provider token yok |
| Observation | alarm, queue, resource ve incident özetleri | owner-only ayrıntı logu |

Teknik operatör komutları çalıştırır; ürün sahibi GO/NO-GO ve external mutation onayını verir;
security reviewer isolation/RBAC/mail webhook bulgularını kapatır; on-call alarmı gerçekten teslim
aldığını teyit eder. Aynı kişi tek başına deploy, doğrulama ve GO imzası vermez.

## 20. Son kontrol listesi

- [ ] `server_switch` temiz review edilmiş exact SHA’da; kullanıcı kirli dosyaları değişmedi
- [ ] Canlı baz doğrulandı; gerekirse live-base overlay full gate geçti
- [ ] Hostinger KVM 4 Germany/Ubuntu 24.04 envanter ve dış scan green
- [ ] Production secret ayrımı ve startup reuse kontrolleri green
- [ ] App ve backup B2 bucket/key/policy ayrımı read-back ile green
- [ ] PG16/vector/migration ve initial admin/passkey green
- [ ] Self-registration kapalı; tenant-access/personnel sınırı green
- [ ] Login, mail verification, forgot/reset/change password ve replay testleri green
- [ ] Gerçek invitation/reset teslimi, SPF/DKIM/DMARC ve SendGrid feedback green
- [ ] Photo/manual private object storage, RAG ve deletion outbox green
- [ ] Nightly signed backup, WAL RPO ve `<4h` PITR drill green
- [ ] Target reset receipt + encrypted snapshot, external-signed target evidence v4 green
- [ ] JIT source/recovery secret revocation receipt + canlı public/target-signer read-back green
- [ ] Monitor failure alert ve independent uptime handoff green
- [ ] Full quality/security/E2E/rehearsal/100 VU + signed direct-origin revocation gate green
- [ ] Cloudflare exact dört-A CAS receipt + external local RELEASE imzası green
- [ ] Pazar 02:00–04:00 ekip ve rollback yetkisi hazır
- [ ] İlk 60 dakika write-blocked tamamlandı
- [ ] İlk write öncesi son GO kaydı alındı
- [ ] Yedi günlük observation sonrası ayrı retirement onayı alındı
