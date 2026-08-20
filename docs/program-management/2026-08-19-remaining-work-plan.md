# Neryth Kalan İşler Uygulama Planı

**Plan tarihi:** 2026-08-19
**Başlangıç snapshotı:** `main` (2026-08-20 mainline reconciliation sonrası)
**Canlı production:** `f9d9f84973f433ae81057b396408dce113006d4b`
**Amaç:** İlk müşteri pilotunu bozmadan release otoritesini, güncel kanıtı, plan durumlarını ve dokümantasyon yapısını tek bir güvenilir hatta kapatmak.

## 2026-08-19 yürütme durumu

| Task | Durum | Kapanış / açık sınır |
|---|---|---|
| 1. Kanonik release branch | DONE | İzole `codex/program-closure-20260819` hattı production SHA'nın descendant'ı; dirty kaynak worktree korunuyor. |
| 2. Canlı exact-SHA gate | DONE | Backend full ve guarded `all` exact closure SHA'da sıfır fail; production monitor, AI, backup ve statik/build kapıları yeşil. |
| 3. `Neryth_prod_12Aug` konsolidasyonu | DONE | Closure packet, risk register ve worktree disposition kaydı üretildi. |
| 4. Status-missing planlar | DONE | 18 belgenin tamamı karar registry'sine bağlandı; status-missing sayısı sıfır. |
| 5. Eski geniş V7 plan uzlaştırması | DONE | Üç plan runtime/release otoritesiyle karşılaştırıldı ve historical/superseded olarak sınıflandırıldı. |
| 6. Conductor state | DONE | Stale schedule açık reason ile paused/retired yapıldı. |
| 7. V8 G0 | WAITING BY POLICY | Ayrı açık kullanıcı talebi ve G0 yeniden audit olmadan uygulama başlamaz. |
| 8. Telemetry | DONE — CANCELLED/RE-SCOPED | Hardware-first kapsam iptal; manual/CSV/API connector software-only sınırı kayda alındı. |
| 9. Shift Tracking | DONE | Migration, servis, route, UI ve gerçek PostgreSQL kanıtı bulunan tamamlanmış iş olarak kataloglandı. |
| 10. Provider/mobile sınırları | DONE | AI açık ve canlı smoke yeşil; SendGrid no-payment kararıyla kapalı; mobile web hükmünden ayrı. |
| 11. Worktree pruning | DONE | Yalnız fiziksel dizini olmayan 22 metadata kaydı prune edildi; gerçek/dirty worktree'ler korundu. |
| 12. Doküman ağacı | DONE — NON-DESTRUCTIVE DECISION | Fiziksel taşıma yerine sıfır kırık linkli merkezi indeks + Masaüstü mirror seçildi; kaynak belgeler yerinde kaldı. |
| 13. Mainline reconciliation | DONE | `main` iki normal fast-forward ile production-descendant hatta getirildi; 27 merged remote ref silindi, iki divergent remote ref ve 38 local worktree korundu. Hosted CI ödeme kapısında runner başlamadan bloklu; ödeme yapılmadı ve local CI replica açıkça kaydedildi. |

### Action-time release recheck — 2026-08-19T14:36:30Z

- Production HEAD ve deployed marker `f9d9f84…`; containers, internal/public API, TLS, queues ve ClamAV sağlıklı.
- Exact predeploy backup `predeploy_20260819_172310` owner Mac'e çekildi, doğrulandı ve remote acknowledgement tamamlandı.
- `monitor.sh` fresh `passed` receipt'i yayımladı; receipt SHA'sı canlı release ile eşleşiyor.
- Owner-Mac LaunchAgent 30 dakikalık aralıkla kurulu; son run exit 0 ve committed set yeniden doğrulaması idempotent.
- Deploy ve backup scriptlerindeki host `NODE_ENV` bağımlılığı ve committed-set ACK tekrarı kapatıldı; final operasyon paketi 201/201 PASS.

Bu tablodaki `DONE`, ilgili planın belirtilen kabul sınırında kapandığını ifade eder. `PENDING FINAL GATE` ve `WAITING BY POLICY` maddeleri terminal release hükmüne otomatik olarak dahil edilmez.

## Kalan gerçek işler

| Öncelik | İş | Kabul sınırı |
|---|---|---|
| P0 müşteri başına | Onaylı sözleşme, privacy/terms ve gerekiyorsa DPA | Gerçek müşteri veya kişisel veri alınmadan imzalı/onaylı süreç tamamlanır. |
| P0 müşteri başına | Tenant/facility/RBAC smoke ve destek sahibi | Başka tenant/facility verisi görünmez; owner destek ve escalation kaydı oluşturulur. |
| P1 operasyon | Ücretsiz/owner-onaylı bağımsız alarm teslim kanalı | SendGrid veya ücretli provider kullanmadan gerçek outage alarmı teslim kanıtı. Mevcut monitor/log kapısı çalışır, dış teslim SLA'sı iddia edilmez. |
| P1 operasyon | Availability ve backup/readiness heartbeat ayrımı | Sağlıklı site stale backup/readiness nedeniyle `down` sayılmaz; iki ayrı receipt ve alarm metni üretilir. |
| P1 kalite | Frontend global coverage borcu | Mevcut ratchet gevşetilmeden satır/fonksiyon/branch oranları uzun vadeli %80 hedefinin üzerine çıkar; yeni exclusion veya skip eklenmez. |
| P1 ürün | System KB kapanış receipt'i | Facility/tenant scope, içerik otoritesi ve retrieval acceptance bağımsız PASS. |
| P2 altyapı | External staging canlı rehearsal | Yalnız ücretsiz ve ayrılmış kaynaklar sağlanırsa v6 contract gerçek girdilerle çalıştırılır; production müşterisini bloklamaz. |
| Ayrı program | Native mobile ve V8 G0 | Web/PWA pilotundan ayrı approval, gerçek cihaz/store ve yeni G0 kanıtı gerekir. |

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

- [x] Production SHA `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` için temiz bir release/docs worktree oluştur.
- [x] `server_switch` içindeki 46 unpublished commit ve dirty/untracked dosyaları salt-okunur envanterle candidate/redundant/user-owned olarak ayır.
- [x] Production descendant hattını kanonik taban seç; yalnız doğrulanmış, üretimde gerekli ve kullanıcı-owned olmayan dokümantasyon değişikliklerini seçici olarak taşı.
- [x] Merge-base, tree hash, branch upstream ve exact commit listesini bir receipt'e yaz.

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

- [x] Final clean closure commit üzerinde backend full suite ve guarded `all` tekrarını tamamla; diğer backend/frontend typecheck, lint, build, Vitest, Prisma, raw-SQL, upsert, API ve i18n kapıları yeşil.
- [x] Guarded disposable PostgreSQL ve ilgili scanner/RAG lifecycle testlerini sıfır gizli skip ile çalıştır.
- [x] Production'da deploy yapmadan `monitor.sh`ın güncel health/queue/AI/backup kontrollerini çalıştır ve persistent success receipt'i doğrula.
- [x] Dış `app.neryth.com/api/health`, runtime/facility guard kanıtı ve gerçek AI smoke akışını exact timestamp ile kaydet.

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

- [x] Her alt worktree için branch, HEAD, unique commit, dirty status ve owner envanteri çıkar.
- [x] Production SHA'ya ulaşmış değişiklikleri `integrated`, ulaşmamışları `candidate`, eski kalanları `superseded`, user-owned olanları `preserve` olarak işaretle.
- [x] Security, coverage, mobile, operations ve staging kanıtlarını exact source SHA ile tek matriste birleştir.
- [x] Eski final packet/risk kayıtlarını yeni exact HEAD'e bağla veya açıkça historical yap.

**Kapanış kanıtı:** Bir final approval packet, bir risk register, bir worktree disposition manifesti; hiçbir belirsiz “done” iddiası kalmaması.

**Rollback:** Yalnız doküman üretilir; worktree silme bu task'ta yapılmaz.

## P1 — Program durumlarını kapatma

### Task 4: Status-missing planları tek tek karara bağla

**Kaynak:** [Status-missing plan indeksi](plans/04-status-missing/INDEX.md)

- [x] Her plan için `ACTIVE`, `COMPLETED`, `CANCELLED` veya `HISTORICAL` kararı ver.
- [x] Kararı merkezi registry'de status, kanıt ve gerekçe alanlarıyla kaydet.
- [x] Telemetry HTML kopyalarını silmeden kanonik karar/supersession metadatasına bağla.
- [x] God Dashboard off-limits sınırını koru; yalnız plan durumunu etiketle.

**Kapanış kanıtı:** `04-status-missing` sayısı sıfır; katalog üreticisi duplicate/unclassified sıfır verir.

**Rollback:** Metadata patch'i ayrı commit olur; içerik kaynakları taşınmaz.

### Task 5: Devam eden üç ana V7 planını runtime ile uzlaştır

**Kaynaklar:**

- `docs/superpowers/plans/2026-07-14-cp2-component-inventory-foundation.md`
- `docs/superpowers/plans/2026-07-18-local-runtime-and-external-validation.md`
- `docs/superpowers/plans/2026-07-19-production-functionality-completion.md`

- [x] Her geniş planı runtime/release otoritesiyle karşılaştır ve current/historical kararını yaz.
- [x] Production davranışıyla kapanmış stale checklistleri exact receipt'e bağla.
- [x] Gerçek açık P0/P1 maddelerini bu merkezi kalan işler planında dar görevlere ayır; eski geniş planları doğrudan yürütme.
- [x] Üç geniş V7 planını historical/superseded indeksine bağla.

**Kapanış kanıtı:** Her açık adımın owner, source SHA, test ve terminal sonucu var.

### Task 6: Conductor state'i güncelle veya bilinçli emekli et

**Kaynaklar:**

- `.conductor/state.json`
- `.conductor/dashboard.md`
- `reports/conductor/`

- [x] 2026-07-20'de kalan schedule kaydının hâlâ operasyonel olmadığını doğrula.
- [x] Stale conductor'ı yeniden çalıştırmak yerine retirement kararını seç.
- [x] Schedule'ı `paused` ve açık reason ile kapat; geçmiş next-run değerini aktifmiş gibi gösterme.

**Kapanış kanıtı:** UI banner, state, dashboard ve gerçek scheduler aynı durumu gösterir.

## P2 — Ürün kapsamı ve teknik borç

### Task 7: V8 G0 yeniden audit kararı

**Kaynaklar:**

- `.v8/state.json`
- `docs/superpowers/plans/2026-07-17-neryth-v8-maritime-program-master-plan.md`
- `docs/v8/`

- [ ] Yalnız kullanıcı V8 planlama çalışmasını ayrıca başlattığında exact merged baseline'i doğrula.
- [ ] O ayrı turda concurrent writer, baseline SHA, V7.6 confirmation ve process ownership blockerlarını yeniden audit et.
- [x] G0 PASS olmadan research, external write, implementation veya production adımı açmama sınırını koru.

**Kapanış kanıtı:** Güncel blocker fingerprint ve açık PASS/WAITING kararı; implementation yetkisi ancak ayrı kullanıcı kararıyla değişir.

### Task 8: Telemetry planını software-only ürün sınırına göre yeniden kararlaştır

**Kaynaklar:**

- `docs/plans/Neryth_Telemetry_Master_Plan.md`
- `docs/plans/Neryth_Telemetry_Master_Plan.html`
- `docs/plans/NERYTH_TELEMETRY_MASTER_PLAN_V8.html`
- `AGENTS.md`

- [x] Donanım/sensör sahipliğini Neryth'in software-only sözleşmesine karşı değerlendir.
- [x] Uygun çözüm olarak manuel veri, CSV/API import ve üçüncü taraf connector sınırlarını tanımla; Neryth donanım ürünü varsayımını kaldır.
- [x] Hardware-first planları historical/cancelled yap ve tek product-boundary kararını üret.

**Kapanış kanıtı:** Tek kanonik telemetry kararı, çelişkisiz mimari ve açık maliyet/operasyon sınırı.

### Task 9: Shift Tracking için ürün ve release kararı

**Kaynak:** `reports/conductor/feature/SHIFT_TRACKING_PLAN.md`

- [x] Vardiya/handover kapsamını mevcut implementasyon ve plan kanıtıyla doğrula.
- [x] Facility isolation, role access, offline davranış ve mobile sınırını mevcut acceptance/test kanıtına bağla.
- [x] Canlı migration/service/routes/UI ve gerçek PostgreSQL kanıtıyla completed kararını yaz.

**Kapanış kanıtı:** Açık GO/NO-GO ve karara bağlı tek uygulama planı.

### Task 10: Provider ve mobil sınırlarını net kapat

- [x] OpenAI model/embedding smoke receipt'ini üret; mevcut rate/usage kontrolleriyle AI'yı açık tut.
- [x] SendGrid'i `DEFERRED_BY_OWNER_NO_PAYMENT` olarak koru; ödeme veya onboarding adımı üretme.
- [x] Sentry'yi pilot için opsiyonel ve yalnız ücretsiz-plan karar sınırında tut; otomatik ücretli activation yapma.
- [x] Mobile worktree'yi web release kanıtından ayrı tut; gerçek cihaz/provider upload kanıtı olmadan mobile ready deme.

**Kapanış kanıtı:** Provider karar matrisi ve yanlış çapraz-kapsam release iddiası olmaması.

## P3 — Doküman ve worktree hijyeni

### Task 13: Mainline ve branch otoritesini uzlaştır

- [x] `origin/main` ile production-descendant closure hattının ancestry ve tree ilişkisini doğrula.
- [x] Temiz `codex/mainline-reconciliation-20260820` worktree'sinde strict fast-forward adayını kur.
- [x] Divergent server-switch, mobile, V8 ve security-test hatlarını ana branch'ten ayrı tut.
- [x] Açık gate register ve branch reconciliation receipt üret.
- [x] Exact candidate local test/CI-replica kapılarını tamamla; hosted GitHub Actions'ın ödeme yüzünden runner başlamadan bloklandığını ayrı dış kapı olarak kaydet.
- [x] Remote `main`i iki compare-and-fast-forward adımıyla (`a00cb9e…` → `f9d9f84…` → exact candidate) force kullanmadan güncelle.
- [x] Main'e tamamen merged 27 remote branchi erişilebilirlik readback'inden sonra sil; 14 dirty dahil 38 lokal worktree'yi koru.

**Kapanış kanıtı:** `origin/main` exact final SHA readback, current CI, retained divergent ref listesi ve production runtime ayrımı.

### Task 11: Worktree disposition ve güvenli pruning

**Kaynak:** [Worktree registry](inventory/WORKTREE_REGISTRY.md)

- [x] Her prunable veya nested worktree için owner/unique-commit/dirty-file kontrolü yap.
- [x] User-owned veya kanıt taşıyan worktree'leri archive/preserve et.
- [x] Yalnız fiziksel dizini olmayan metadata kayıtlarını `git worktree prune --dry-run` sonrası prune et.
- [x] Önce/sonra registry ve branch reachability receipt'i üret.

**Kapanış kanıtı:** Sahipsiz stale kayıt sıfır; hiçbir unique commit veya dirty dosya kaybolmamış.

**Rollback:** Prune öncesi branch/tag/bundle; geniş `rm -rf`, reset veya clean kullanılmaz.

### Task 12: Fiziksel doküman ağacını ancak temiz branch'te sadeleştir

**Kaynaklar:**

- `docs/program-management/`
- katalogdaki 73 plan ve 142 rapor

- [x] Temiz docs/release branch oluştur ve tüm kanonik kaynakları katalogla.
- [x] Fiziksel taşımanın çok sayıda mevcut bağlantıyı kıracağını belirleyerek merkezi indeks yaklaşımını seç.
- [x] Duplicate HTML/Markdown/office dosyalarını silmeden kanonik ve historical kararını yaz.
- [x] Katalog linkleri, sınıflandırma, duplicate ve whitespace kontrollerini doğrula; final clean-tree tekrarını terminal gate'e bağla.

**Kapanış kanıtı:** Zero broken link, zero unclassified source, clean diff, independent review ve geri dönüş manifesti.

**Rollback:** Tek docs commit'i geri alınabilir; kaynak dosyalar commit öncesi taşınmaz.

## Sıralama ve terminal kapı

1. Task 1–3 kapanmadan production için yeni genel-release iddiası verilmez.
2. Task 4–6 durum doğruluğunu kapatır; Task 7–10 ürün kararlarıdır ve bağımsız onay sınırları vardır.
3. Task 11–12 en son yürütülür; doküman düzeni için canlı kanıt veya kullanıcı dosyası riske atılmaz.
4. Terminal PASS için clean canonical branch, current monitor receipt, exact-head full gate, final approval packet, sıfır status-missing plan ve doğrulanmış katalog gerekir.
