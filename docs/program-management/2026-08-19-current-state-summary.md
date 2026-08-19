# Neryth Güncel Durum ve Plan/Rapor Konsolidasyon Raporu

**Rapor tarihi:** 2026-08-19
**Katalog snapshotı:** `codex/program-closure-20260819` (production descendant closure hattı)
**Canlı production:** `1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Kapsam:** Ana repo kanonik plan/rapor corpus'u, production kanıtları ve V8/Conductor state; mobile worktree kayıtları katalogda tutulur fakat release hükmü ayrıdır.

## 1. Yönetici özeti

Neryth'in web production hattı ilk 3–5 yakından desteklenen müşteri pilotu için çalışmaktadır: sunucu `HEAD` ve deploy markerı aynı exact SHA'yı göstermektedir; backend, worker, PostgreSQL, Redis ve ClamAV container health durumları `healthy`, frontend containerı `running` durumundadır. Dış API, SPA/asset, TR/EN landing, TLS, service worker, queue ve kaynak kontrolleri sağlıklıdır. Ancak action-time recheck sırasında en yeni scheduled backup henüz owner-Mac off-site acknowledgement almamıştır; bu nedenle monitor fail-closed çalışmış ve başarı receipt'ini kaldırmıştır. Yeni deploy ve müşteri onboarding'i bu exact backup seti doğrulanıp fresh monitor receipt üretilene kadar HOLD durumundadır.

AI kapalı değildir. Canlı backend üzerinden müşteri verisi içermeyen gerçek OpenAI smoke çalıştırılmış; `gpt-4o-mini` exact `OK`, `text-embedding-3-small` ise 1536 boyutlu vektör döndürmüştür. SendGrid kullanıcının ödeme yapmama kararı nedeniyle bilinçli olarak ertelenmiştir; ücretli aktivasyon açık görev değildir.

Persistent monitor receipt'i `2026-08-19T07:50:33Z` tarihinde exact production SHA için yazılmıştı. `2026-08-19T12:25Z` action-time doğrulamasında yeni `scheduled_20260819_121501` setinin `offsite_committed=false` ve `owner-mac-pull-pending` olduğu görüldü; cron monitorü bu nedenle her beş dakikada fail ediyor ve `last-monitor-success.json` mevcut değil. Önceki `scheduled_20260819_061501` seti owner Mac'te doğrulanmıştır, fakat bu önceki receipt en yeni backup'ın yerine kullanılamaz. Release/plan otoritesi production descendant `codex/program-closure-20260819` hattında birleştirilmiştir. Final clean-tree guarded rehearsal `43f99fa9e8c729ae1d24762ac213348cbc7def7d` üzerinde full browser, gerçek PostgreSQL isolation ve AI/RAG kapılarıyla sıfır skip/fail tamamlanmıştır. Hüküm yine de genel kullanıma açılma değildir: email kapalı, legal doküman rotaları owner onayı bekliyor ve mobile ayrıdır.

## 2. Güncel kanıt tablosu

| Alan | Güncel kanıt | Hüküm |
|---|---|---|
| Production source | Sunucu `HEAD` = deploy marker = `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` | PASS |
| Container durumu | backend/worker/db/redis/clamav `healthy`; frontend `running` | PASS |
| Backend sağlık | Container içi `127.0.0.1:3001/api/health` → 200 | PASS |
| Dış sağlık | `neryth.com` → `app.neryth.com`; redirect takipli `/api/health` → 200 | PASS |
| AI | OpenAI anahtarı mevcut; `gpt-4o-mini` + `text-embedding-3-small` | AÇIK |
| SendGrid | Conductor kararı: activation abandoned/deferred | BİLİNÇLİ KAPALI |
| Persistent monitor receipt | Önceki PASS `2026-08-19T07:50:33Z`; action-time `2026-08-19T12:25Z` recheckte dosya yok | **HOLD** |
| Off-site backup | Önceki `scheduled_20260819_061501` PASS; en yeni `scheduled_20260819_121501` owner-Mac pull bekliyor | **HOLD** |
| Dokümantasyon branch'i | Production descendant closure branch oluşturuldu; eski dirty tree korunuyor | PASS |
| Guarded release rehearsal | `43f99fa…`; focused 5/5, full 48/48, isolation 120/120, AI/RAG 38/38; global-zero cleanup | PASS |
| Origin ilişkisi | Yerel `server_switch`, `origin/server_switch` önünde 46 commit | YAYIN/KARAR GEREKLİ |
| V8 | `G0_REAUDIT_REQUIRED`, planning-only, uygulama/yazma/prod yetkisi false | BAŞLAMADI |
| Conductor | Stale schedule aktif otorite olmaktan çıkarıldı; reason ile paused | RETIRED/PAUSED |

## 3. Plan envanteri

Toplam **73 benzersiz kanonik plan** sınıflandırılmıştır. Nested worktree kopyaları tekrar sayılmamıştır.

| Durum | Adet | Yorum |
|---|---:|---|
| Completed | 9 | Checkbox veya exact runtime/release kanıtıyla kapanmış |
| In progress | 2 | System KB kapanış borcu ve gerçek external staging prerequisite'leri |
| Not started | 19 | Hiç kapanmış adım yok ya da state uygulamayı açıkça yetkilendirmiyor |
| Status missing | 0 | Tüm eksik statüler merkezi karar registry'sine bağlandı |
| Historical / cancelled | 43 | Arşivlenmiş, iptal edilmiş veya daha yeni release tarafından supersede edilmiş |

Tam satır listeleri [plan durum kataloğunda](plans/README.md) bulunur.

### 3.1 Yapılan planlar

- Final gate checklist'in snapshot-spesifik 11 adımı kapanmış.
- Landing copy security hardening planı 16/16 tamamlanmış.
- Server switch hedefi canlı exact-SHA ve container readback ile gerçekleşmiş; dosyanın eski açık checkboxları güncel değildir.
- Production OpenAI pilotu canlı release SHA üzerinde doğrulanmış; AI açık tutulmuştur.
- Plan/rapor dokümantasyon merkezi bu çalışma ile tamamlanmıştır.

### 3.2 Devam eden planlar

- System Knowledge Base: içerik üretimi başlamış; kapanış raporu yok.
- Non-mobile external staging: kod/kontrat mevcut; gerçek ücretsiz/ayrı staging provider girdileri eksik.

Önceki katalogda aktif görünen CP2 component inventory (**22/86**), local runtime/external validation (**41/135**) ve production functionality completion (**13/57**) geniş checklistleri güncel runtime ve release otoritesiyle uzlaştırılarak historical/superseded sınıfına alındı. Bu oranlar uygulanmamış ürün özelliği oranı değildir; yalnız eski plan dosyalarının checkbox durumudur.

### 3.3 Başlamayan planlar

- V8 Maritime master planı ve known-gaps uygulaması state tarafından açıkça yetkisiz/başlamamış durumda.
- Telemetry'nin hardware-first üç varyantı software-only ürün kararıyla iptal edilip historical yapıldı; yalnız manuel/CSV/API connector sınırı gelecekte ayrı plan olabilir.
- Shift Tracking canlı migration/service/routes/UI/API ve gerçek PostgreSQL testleriyle tamamlandı.
- Çok sayıda eski deployment/test/TODO checklist'i 0 açık durumunda; bunlar önce production ile uzlaştırılmalı, körlemesine yeniden çalıştırılmamalı.

### 3.4 Durumu eksik planlar

Önceki snapshotta durumu eksik 18 belge vardı. [Plan karar registry'si](inventory/PLAN_DECISION_REGISTRY.md) ile tümü `COMPLETED`, `IN_PROGRESS`, `NOT_STARTED`, `CANCELLED` veya `HISTORICAL` olarak bağlandı; kaynak dosyalar geçmiş/link bütünlüğü için yerinde tutuldu.

### 3.5 Tarihsel planlar

43 plan historical/cancelled sınıftadır. Eski geniş V7 checklistleri, telemetry hardware kapsamı, preview laboratuvarları ve geçmiş release planları referans için tutulur; yeni çalışma emri olarak kullanılmaz.

## 4. Rapor envanteri

Toplam **142 benzersiz kanonik rapor** konuya göre sınıflandırılmıştır.

| Konu | Adet | Kullanım |
|---|---:|---|
| Release/production | 35 | Deploy, exact SHA ve production verdict |
| Security | 14 | İzolasyon, auth, privacy, provider ve dependency kanıtları |
| Quality/testing | 10 | Test, QA, coverage, smoke ve bug kanıtları |
| Product/UX | 14 | Landing, UI/UX, tasarım, SRS/SDD ve erişilebilirlik |
| Market/commercial | 10 | Pazar, fiyat, rekabet ve sunumlar |
| Operations/incidents | 44 | Runtime, email, backup, storage ve incident kayıtları |
| Historical | 15 | Eski sürüm/phase raporları |

Tam satır listeleri [rapor konu kataloğunda](reports/README.md) bulunur. İndekslerdeki `PASS` ve `open-blocked-fail` sayıları belge içindeki kelime sinyalidir; tek başına kalite hükmü değildir.

## 5. Eksik kalan program seviyeleri

### P0 — Müşteri onboarding önkoşulu

1. Owner-approved privacy/terms/cookies/security/DPA belgeleri olmadan gerçek müşteri verisi onboarding yapılmamalıdır.

Backend full ve guarded `all` terminal mühendislik kanıtı kapanmıştır; bu katmanda açık test/rehearsal maddesi yoktur.

### P1 — Kapsam ve durum doğruluğu

1. V8 yalnız planlama scaffold'ıdır; G0 yeniden audit ve ayrı explicit istek olmadan uygulanamaz.
2. System KB için bağımsız kapanış receipt'i yoktur.
3. Non-mobile external staging gerçek credential/resource girdileri sağlanmadan yalnız repo-code seviyesinde tamamdır.

### P2 — Operasyon ve doküman hijyeni

1. 22 fiziksel dizini olmayan stale worktree kaydı metadata-only prune edildi; 37 gerçek kayıt korunuyor.
2. Fiziksel plan/rapor dizin taşıması yapılmamıştır; merkezi indeks katmanı bağlantı kırma riskini ortadan kaldıran kanonik düzen olarak seçilmiştir.
3. Mobile release/evidence ayrı worktree'dedir ve bu raporun production-ready hükmüne dahil değildir.
4. Sentry staging/production iyileştirmeleri opsiyonel olarak ayrıca değerlendirilmelidir; SendGrid ödeme/aktivasyonu kapsam dışıdır.

## 6. Bu çalışmada oluşturulan düzen

- Planlar: completed / in-progress / not-started / status-missing / historical.
- Raporlar: release-production / security / quality-testing / product-UX / market-commercial / operations-incidents / historical.
- Kanonik ürün gereksinimleri: `docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md`.
- Kanonik yazılım tasarımı: `docs/specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md`.
- Her satır orijinal kaynağa bağlanır; hiçbir eski dosya taşınmaz veya yeniden adlandırılmaz.
- Aynı navigasyon ağacı Masaüstünde `Neryth-Plan-Rapor-Merkezi` adıyla oluşturulur.
- Gelecekte fiziksel taşıma yapılacaksa temiz docs branch, link rewrite ve exact verification gerekecektir.

## 7. Nihai durum

**Pilot production:** Çalışıyor ve AI açık; fakat en yeni backup off-site acknowledgement ve fresh monitor receipt tamamlanana kadar yeni deploy/onboarding HOLD.
**Genel release kanıtı:** 3–5 yakından desteklenen müşteri için mühendislik operating-envelope GO; action-time backup/monitor kapısı tekrar yeşil olmadan yeni müşteri aktivasyonu veya deploy yok. Broad/GA değildir; her müşteri onboarding'i öncesi legal/privacy/DPA önkoşulu ayrıca zorunludur.
**Plan/rapor görünürlüğü:** Bu katalogla tamamlandı.
**Sıradaki otorite:** [Kalan işler uygulama planı](2026-08-19-remaining-work-plan.md).
