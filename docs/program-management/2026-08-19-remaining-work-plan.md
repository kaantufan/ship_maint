# Neryth Kalan İşler Uygulama Planı

**Plan tarihi:** 2026-08-19
**Başlangıç snapshotı:** `codex/program-closure-20260819@1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Canlı production:** `1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Amaç:** İlk müşteri pilotunu bozmadan release otoritesini, güncel kanıtı, plan durumlarını ve dokümantasyon yapısını tek bir güvenilir hatta kapatmak.

## Uygulama ilkeleri

- Her aşama temiz, ayrı bir `codex/` branch/worktree üzerinde yürütülür.
- Production'a yalnız exact SHA, geri dönüş noktası ve action-time onay ile dokunulur.
- Mevcut dirty `server_switch` worktree'sinde reset, clean, prune, toplu taşıma veya commit yapılmaz.
- Mobil kapsamı ayrı tutulur; web release hükmüne yanlışlıkla eklenmez.
- SendGrid için ödeme, activation veya provider onboarding yapılmaz.
- AI açık kalır; OpenAI maliyet limiti ve kullanım alarmı korunur.
- V8 uygulaması G0 PASS ve yeni açık kullanıcı talebi olmadan başlamaz.

## P0 — Release otoritesi ve canlı kanıt

### Task 1: Kendi kendine yeterli kanonik release branch'i oluştur

**Kaynaklar:**

- `/Users/kaantufan/Desktop/neryth-customer-pilot-release`
- `/Users/kaantufan/Desktop/neryth`
- `docs/reports/neryth-prod-12aug/`
- `docs/PRODUCTION_VERDICT.md`

- [ ] Production SHA `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` için temiz bir release/docs worktree oluştur.
- [ ] `server_switch` içindeki 46 unpublished commit ve dirty/untracked dosyaları salt-okunur envanterle candidate/redundant/user-owned olarak ayır.
- [ ] Production descendant hattını kanonik taban seç; yalnız doğrulanmış, üretimde gerekli ve kullanıcı-owned olmayan dokümantasyon değişikliklerini seçici olarak taşı.
- [ ] Merge-base, tree hash, branch upstream ve exact commit listesini bir receipt'e yaz.

**Doğrulama:**

```bash
/Library/Developer/CommandLineTools/usr/bin/git status --short
/Library/Developer/CommandLineTools/usr/bin/git rev-parse HEAD^{tree}
/Library/Developer/CommandLineTools/usr/bin/git rev-list --left-right --count <canonical>...<production-sha>
```

**Kapanış kanıtı:** Temiz status, production SHA'yı içeren tek branch hattı, origin upstream kararı ve imzalı/immutable commit listesi.

**Rollback:** Yeni branch/worktree silinebilir; mevcut iki worktree ve production değiştirilmez.

### Task 2: Canlı exact-SHA release gate'ini yeniden üret

**Kaynaklar:**

- `scripts/monitor.sh`
- `scripts/deploy.sh`
- `.github/workflows/ci.yml`
- `backend/src/workers/`
- `tests/e2e/`

- [ ] Canlı SHA'nın temiz checkout'unda backend/frontend typecheck, lint, build, Vitest, Prisma validate/generate, raw-SQL, upsert, API contract ve i18n gate'lerini çalıştır.
- [ ] Guarded disposable PostgreSQL ve ilgili scanner/RAG lifecycle testlerini sıfır gizli skip ile çalıştır.
- [ ] Production'da deploy yapmadan `monitor.sh`ın güncel health/queue/AI/backup kontrollerini çalıştır ve persistent success receipt'i doğrula.
- [ ] Dış `app.neryth.com/api/health`, login, facility isolation ve AI smoke akışını exact timestamp ile kaydet.

**Doğrulama:**

```bash
npm run check:raw-sql
npm run check:upsert
node scripts/check-i18n-parity.js --strict
npm run test:e2e
ssh neryth 'test -s /home/kaan/.local/state/neryth/last-monitor-success.json'
```

**Kapanış kanıtı:** Exact SHA, sıfır fail, dürüst skip listesi, current monitor receipt, dış sağlık ve rollback SHA içeren final approval packet.

**Rollback:** Testler salt-okunur/ephemeral kalır; health probe sırasında production yapılandırması değiştirilmez.

### Task 3: `Neryth_prod_12Aug` sonuçlarını tek final pakette konsolide et

**Kaynaklar:**

- `docs/superpowers/plans/2026-08-12-neryth-prod-12aug.md`
- `docs/reports/neryth-prod-12aug/`
- `neryth-prod-12aug*` worktree'leri
- production release worktree

- [ ] Her alt worktree için branch, HEAD, unique commit, dirty status ve owner envanteri çıkar.
- [ ] Production SHA'ya ulaşmış değişiklikleri `integrated`, ulaşmamışları `candidate`, eski kalanları `superseded`, user-owned olanları `preserve` olarak işaretle.
- [ ] Security, coverage, mobile, operations ve staging kanıtlarını exact source SHA ile tek matriste birleştir.
- [ ] Eski final packet/risk kayıtlarını yeni exact HEAD'e bağla veya açıkça historical yap.

**Kapanış kanıtı:** Bir final approval packet, bir risk register, bir worktree disposition manifesti; hiçbir belirsiz “done” iddiası kalmaması.

**Rollback:** Yalnız doküman üretilir; worktree silme bu task'ta yapılmaz.

## P1 — Program durumlarını kapatma

### Task 4: Status-missing planları tek tek karara bağla

**Kaynak:** [Status-missing plan indeksi](plans/04-status-missing/INDEX.md)

- [ ] Her plan için `ACTIVE`, `COMPLETED`, `CANCELLED` veya `HISTORICAL` kararı ver.
- [ ] Kararı `status`, `evidenceSha`, `supersedes/supersededBy`, `closedAt` alanlarıyla belge başına kaydet.
- [ ] Telemetry HTML kopyalarını tek kanonik kaynağa indirgeme kararını ver; dosya silmeden alias/supersession metadatası ekle.
- [ ] God Dashboard off-limits sınırını koru; yalnız plan durumunu etiketle.

**Kapanış kanıtı:** `04-status-missing` sayısı sıfır; katalog üreticisi duplicate/unclassified sıfır verir.

**Rollback:** Metadata patch'i ayrı commit olur; içerik kaynakları taşınmaz.

### Task 5: Devam eden üç ana V7 planını runtime ile uzlaştır

**Kaynaklar:**

- `docs/superpowers/plans/2026-07-14-cp2-component-inventory-foundation.md`
- `docs/superpowers/plans/2026-07-18-local-runtime-and-external-validation.md`
- `docs/superpowers/plans/2026-07-19-production-functionality-completion.md`

- [ ] Her açık checkbox için `implemented`, `still-open`, `superseded` veya `not-applicable` kanıtı ekle.
- [ ] Production davranışıyla kapanmış stale checkboxları exact receipt'e bağla.
- [ ] Gerçekten açık P0/P1 maddeleri ayrı küçük uygulama planlarına böl; geniş eski planları doğrudan yürütme.
- [ ] Kapanan planları completed indeksine taşıyacak metadata ekle.

**Kapanış kanıtı:** Her açık adımın owner, source SHA, test ve terminal sonucu var.

### Task 6: Conductor state'i güncelle veya bilinçli emekli et

**Kaynaklar:**

- `.conductor/state.json`
- `.conductor/dashboard.md`
- `reports/conductor/`

- [ ] 2026-07-20'de kalan schedule kaydının hâlâ operasyonel olup olmadığını doğrula.
- [ ] Devam edecekse temiz exact HEAD'de tek read-only conductor run ile state/dashboard'u yenile.
- [ ] Devam etmeyecekse schedule'ı `paused` ve açık reason ile kapat; geçmiş next-run değerini aktifmiş gibi gösterme.

**Kapanış kanıtı:** UI banner, state, dashboard ve gerçek scheduler aynı durumu gösterir.

## P2 — Ürün kapsamı ve teknik borç

### Task 7: V8 G0 yeniden audit kararı

**Kaynaklar:**

- `.v8/state.json`
- `docs/superpowers/plans/2026-07-17-neryth-v8-maritime-program-master-plan.md`
- `docs/v8/`

- [ ] Yalnız kullanıcı V8 planlama çalışmasını ayrıca başlattığında exact merged baseline'i doğrula.
- [ ] Concurrent writer, baseline SHA, V7.6 confirmation ve process ownership blockerlarını yeniden audit et.
- [ ] G0 PASS olmadan research, external write, implementation veya production adımı açma.

**Kapanış kanıtı:** Güncel blocker fingerprint ve açık PASS/WAITING kararı; implementation yetkisi ancak ayrı kullanıcı kararıyla değişir.

### Task 8: Telemetry planını software-only ürün sınırına göre yeniden kararlaştır

**Kaynaklar:**

- `docs/plans/Neryth_Telemetry_Master_Plan.md`
- `docs/plans/Neryth_Telemetry_Master_Plan.html`
- `docs/plans/NERYTH_TELEMETRY_MASTER_PLAN_V8.html`
- `AGENTS.md`

- [ ] Donanım/sensör sahipliğini Neryth'in software-only sözleşmesine karşı değerlendir.
- [ ] Uygun çözüm olarak manuel veri, CSV/API import ve üçüncü taraf connector sınırlarını tanımla; Neryth donanım ürünü varsayımını kaldır.
- [ ] Karar reddedilirse planı historical/cancelled yap; revize edilirse yeni küçük implementation planı üret.

**Kapanış kanıtı:** Tek kanonik telemetry kararı, çelişkisiz mimari ve açık maliyet/operasyon sınırı.

### Task 9: Shift Tracking için ürün ve release kararı

**Kaynak:** `reports/conductor/feature/SHIFT_TRACKING_PLAN.md`

- [ ] Mevcut production pilot geri bildiriminde vardiya/handover ihtiyacını doğrula.
- [ ] Facility isolation, role access, offline davranış ve mobile sınırını acceptance criteria'ya bağla.
- [ ] Onaylanırsa ayrı clean branch ve migration planı; reddedilirse icebox/historical kararı yaz.

**Kapanış kanıtı:** Açık GO/NO-GO ve karara bağlı tek uygulama planı.

### Task 10: Provider ve mobil sınırlarını net kapat

- [ ] OpenAI için aylık kullanım alarmı, rate limit ve model/embedding smoke receipt'ini sürdür; AI açık kalır.
- [ ] SendGrid'i `DEFERRED_BY_OWNER_NO_PAYMENT` olarak koru; ödeme veya onboarding adımı üretme.
- [ ] Sentry gerekiyorsa ücretsiz plan sınırında ayrı karar kaydı oluştur; otomatik ücretli activation yapma.
- [ ] Mobile worktree'yi web release kanıtından ayrı audit et; gerçek cihaz/provider upload kanıtı olmadan mobile ready deme.

**Kapanış kanıtı:** Provider karar matrisi ve yanlış çapraz-kapsam release iddiası olmaması.

## P3 — Doküman ve worktree hijyeni

### Task 11: Worktree disposition ve güvenli pruning

**Kaynak:** [Worktree registry](inventory/WORKTREE_REGISTRY.md)

- [ ] Her prunable veya nested worktree için owner/unique-commit/dirty-file kontrolü yap.
- [ ] User-owned veya kanıt taşıyan worktree'leri archive/preserve et.
- [ ] Yalnız fiziksel dizini yok, dirty değişikliği yok ve unique commit'i korunmuş kayıtları `git worktree prune --dry-run` sonrası prune et.
- [ ] Önce/sonra registry ve branch reachability receipt'i üret.

**Kapanış kanıtı:** Sahipsiz stale kayıt sıfır; hiçbir unique commit veya dirty dosya kaybolmamış.

**Rollback:** Prune öncesi branch/tag/bundle; geniş `rm -rf`, reset veya clean kullanılmaz.

### Task 12: Fiziksel doküman ağacını ancak temiz branch'te sadeleştir

**Kaynaklar:**

- `docs/program-management/`
- katalogdaki 69 plan ve 90 rapor

- [ ] Temiz docs branch oluştur ve tüm repo içi referansları `rg` ile çıkar.
- [ ] Önce link rewrite manifesti üret; sonra aynı dosya sisteminde atomik taşıma uygula.
- [ ] Duplicate HTML/Markdown/office dosyaları silmeden önce kanonik ve historical kararını yaz.
- [ ] Markdown, HTML, CI, package script ve docs referanslarını yeniden doğrula.

**Kapanış kanıtı:** Zero broken link, zero unclassified source, clean diff, independent review ve geri dönüş manifesti.

**Rollback:** Tek docs commit'i geri alınabilir; kaynak dosyalar commit öncesi taşınmaz.

## Sıralama ve terminal kapı

1. Task 1–3 kapanmadan production için yeni genel-release iddiası verilmez.
2. Task 4–6 durum doğruluğunu kapatır; Task 7–10 ürün kararlarıdır ve bağımsız onay sınırları vardır.
3. Task 11–12 en son yürütülür; doküman düzeni için canlı kanıt veya kullanıcı dosyası riske atılmaz.
4. Terminal PASS için clean canonical branch, current monitor receipt, exact-head full gate, final approval packet, sıfır status-missing plan ve doğrulanmış katalog gerekir.
