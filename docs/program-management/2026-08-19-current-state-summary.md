# Neryth Güncel Durum ve Plan/Rapor Konsolidasyon Raporu

**Rapor tarihi:** 2026-08-19
**Katalog snapshotı:** `codex/program-closure-20260819@1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Canlı production:** `1a0ff96574da53c4a78f268377e821fc3bcb2fdc`
**Kapsam:** Ana repo kanonik plan/rapor corpus'u, production kanıtları ve V8/Conductor state; mobile worktree kayıtları katalogda tutulur fakat release hükmü ayrıdır.

## 1. Yönetici özeti

Neryth'in web production hattı ilk müşteri pilotu için canlıdır: sunucu `HEAD` ve deploy markerı aynı exact SHA'yı göstermektedir; backend, worker, PostgreSQL, Redis ve ClamAV container health durumları `healthy`, frontend containerı `running` durumundadır. Backend iç sağlık isteği `200 {"status":"ok"}` döndürmüş, dış `https://neryth.com/api/health` adresi kanonik `app.neryth.com` yönlendirmesi takip edildiğinde `200` vermiştir.

AI kapalı değildir. Canlı backend ortamında OpenAI anahtarı yapılandırılmış, provider `openai`, chat modeli `gpt-4o-mini`, embedding modeli `text-embedding-3-small` olarak salt-okunur doğrulanmıştır. SendGrid ise kullanıcının ödeme yapmama kararı nedeniyle bilinçli olarak ertelenmiştir; bu bir açık görev değildir.

Yine de “genel kullanıma tamamen hazır” hükmü verilmemelidir. Güncel persistent monitor başarı receipt'i sunucuda yoktur; ana dokümantasyon worktree'si production SHA'nın 640 commit gerisindeki bir atadır; ana branch origin'e göre 46 commit ileridedir; 58 kayıtlı worktree ve önemli miktarda henüz konsolide edilmemiş release/uygulama kanıtı vardır. Ürün canlı, fakat release yönetimi ve kanıt zinciri hâlâ parçalıdır.

## 2. Güncel kanıt tablosu

| Alan | Güncel kanıt | Hüküm |
|---|---|---|
| Production source | Sunucu `HEAD` = deploy marker = `1a0ff96574da53c4a78f268377e821fc3bcb2fdc` | PASS |
| Container durumu | backend/worker/db/redis/clamav `healthy`; frontend `running` | PASS |
| Backend sağlık | Container içi `127.0.0.1:3001/api/health` → 200 | PASS |
| Dış sağlık | `neryth.com` → `app.neryth.com`; redirect takipli `/api/health` → 200 | PASS |
| AI | OpenAI anahtarı mevcut; `gpt-4o-mini` + `text-embedding-3-small` | AÇIK |
| SendGrid | Conductor kararı: activation abandoned/deferred | BİLİNÇLİ KAPALI |
| Persistent monitor receipt | `last-monitor-success.json` yok | AÇIK KANIT EKSİĞİ |
| Dokümantasyon branch'i | `server_switch` production atasının 640 commit gerisinde | KONSOLİDASYON GEREKLİ |
| Origin ilişkisi | Yerel `server_switch`, `origin/server_switch` önünde 46 commit | YAYIN/KARAR GEREKLİ |
| V8 | `G0_REAUDIT_REQUIRED`, planning-only, uygulama/yazma/prod yetkisi false | BAŞLAMADI |
| Conductor | Son gerçek run 2026-07-20; schedule kaydı geçmişte kalmış | STALE |

## 3. Plan envanteri

Toplam **72 benzersiz kanonik plan** sınıflandırılmıştır. Nested worktree kopyaları tekrar sayılmamıştır.

| Durum | Adet | Yorum |
|---|---:|---|
| Completed | 5 | Checkbox veya exact runtime/release kanıtıyla kapanmış |
| In progress | 5 | Uygulama kanıtı var; açık adım veya kapanış borcu sürüyor |
| Not started | 19 | Hiç kapanmış adım yok ya da state uygulamayı açıkça yetkilendirmiyor |
| Status missing | 18 | Plan var; güvenilir kapanış/supersession metadatası yok |
| Historical | 25 | Arşivlenmiş veya daha yeni release tarafından supersede edilmiş |

Tam satır listeleri [plan durum kataloğunda](plans/README.md) bulunur.

### 3.1 Yapılan planlar

- Final gate checklist'in snapshot-spesifik 11 adımı kapanmış.
- Landing copy security hardening planı 16/16 tamamlanmış.
- Server switch hedefi canlı exact-SHA ve container readback ile gerçekleşmiş; dosyanın eski açık checkboxları güncel değildir.
- Production OpenAI pilotu canlı release SHA üzerinde doğrulanmış; AI açık tutulmuştur.
- Plan/rapor dokümantasyon merkezi bu çalışma ile tamamlanmıştır.

### 3.2 Devam eden planlar

- CP2 component inventory foundation: **22/86** checkbox.
- Local runtime/external validation: **41/135** checkbox.
- Production functionality completion: **13/57** checkbox.
- `Neryth_prod_12Aug`: çok sayıda worktree ve production release sonucu var; tek kapanış paketi ve exact-head kanıt matrisi yok.
- System Knowledge Base: içerik üretimi başlamış; kapanış raporu yok.

Bu oranlar uygulanmamış ürün özelliği oranı değildir; yalnız ilgili plan dosyasının checkbox durumudur. Runtime ile uzlaştırılmadan “eksik özellik” diye yorumlanmamalıdır.

### 3.3 Başlamayan planlar

- V8 Maritime master planı ve known-gaps uygulaması state tarafından açıkça yetkisiz/başlamamış durumda.
- Telemetry master planı 0/148 ve repo'nun software-only ürün sınırıyla çelişen donanım/telemetri varsayımları içeriyor; doğrudan uygulanmamalı.
- Shift Tracking spec'i hazır fakat uygulama/kapanış kanıtı yok.
- Çok sayıda eski deployment/test/TODO checklist'i 0 açık durumunda; bunlar önce production ile uzlaştırılmalı, körlemesine yeniden çalıştırılmamalı.

### 3.4 Durumu eksik planlar

18 belgede güvenilir `status`, `supersedes`, `closedAt`, exact SHA veya kapanış receipt'i yoktur. Özellikle telemetry'nin HTML varyantları, inspection, multi-sector V6, V7.6 user-test/UX, God Dashboard ve bazı landing/RAG planları aynı problem sınıfındadır. Bunlar için kod yazmaktan önce metadata kararı gerekir: aktif, tamamlandı, iptal veya historical.

### 3.5 Tarihsel planlar

25 plan historical sınıftadır. V3–V5 multi-sector, V7/V7.1/V7.2, eski test/stress/Sentry ve arşiv planları referans için tutulur; yeni çalışma emri olarak kullanılmaz.

## 4. Rapor envanteri

Toplam **140 benzersiz kanonik rapor** konuya göre sınıflandırılmıştır.

| Konu | Adet | Kullanım |
|---|---:|---|
| Release/production | 35 | Deploy, exact SHA ve production verdict |
| Security | 14 | İzolasyon, auth, privacy, provider ve dependency kanıtları |
| Quality/testing | 10 | Test, QA, coverage, smoke ve bug kanıtları |
| Product/UX | 12 | Landing, UI/UX, tasarım ve erişilebilirlik |
| Market/commercial | 10 | Pazar, fiyat, rekabet ve sunumlar |
| Operations/incidents | 44 | Runtime, email, backup, storage ve incident kayıtları |
| Historical | 15 | Eski sürüm/phase raporları |

Tam satır listeleri [rapor konu kataloğunda](reports/README.md) bulunur. İndekslerdeki `PASS` ve `open-blocked-fail` sayıları belge içindeki kelime sinyalidir; tek başına kalite hükmü değildir.

## 5. Eksik kalan program seviyeleri

### P0 — Release otoritesi ve kanıt zinciri

1. Production release branch'i ile ana geliştirme/dokümantasyon branch'i aynı kanonik hatta birleştirilmemiştir.
2. Canlı SHA için güncel, kalıcı `last-monitor-success.json` receipt'i yoktur.
3. `Neryth_prod_12Aug` final packet'i canlı hatta mevcuttur; exact canlı SHA ve yeni closure branch'ine yeniden bağlanması gerekir.

### P1 — Kapsam ve durum doğruluğu

1. 18 planın aktif/tamamlandı/iptal/historical statüsü eksiktir.
2. V8 yalnız planlama scaffold'ıdır; G0 yeniden audit edilmeden uygulanamaz.
3. Telemetry planı mevcut software-only ürün sözleşmesiyle uzlaştırılmamıştır.
4. Conductor schedule/state kaydı yaklaşık bir aydır yenilenmemiştir.

### P2 — Operasyon ve doküman hijyeni

1. 58 worktree'nin önemli bölümü stale/prunable veya kapanışsızdır.
2. Fiziksel plan/rapor dizin taşıması yapılmamıştır; bu bilinçli güvenlik kararıdır.
3. Mobile release/evidence ayrı worktree'dedir ve bu raporun production-ready hükmüne dahil değildir.
4. Sentry staging/production iyileştirmeleri opsiyonel olarak ayrıca değerlendirilmelidir; SendGrid ödeme/aktivasyonu kapsam dışıdır.

## 6. Bu çalışmada oluşturulan düzen

- Planlar: completed / in-progress / not-started / status-missing / historical.
- Raporlar: release-production / security / quality-testing / product-UX / market-commercial / operations-incidents / historical.
- Her satır orijinal kaynağa bağlanır; hiçbir eski dosya taşınmaz veya yeniden adlandırılmaz.
- Aynı navigasyon ağacı Masaüstünde `Neryth-Plan-Rapor-Merkezi` adıyla oluşturulur.
- Gelecekte fiziksel taşıma yapılacaksa temiz docs branch, link rewrite ve exact verification gerekecektir.

## 7. Nihai durum

**Pilot production:** Çalışıyor; AI açık.
**Genel release kanıtı:** Eksik persistent monitor receipt'i ve branch/worktree parçalanması nedeniyle tam kapanmış değil.
**Plan/rapor görünürlüğü:** Bu katalogla tamamlandı.
**Sıradaki otorite:** [Kalan işler uygulama planı](2026-08-19-remaining-work-plan.md).
