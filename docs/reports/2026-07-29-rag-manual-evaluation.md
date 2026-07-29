# RAG resmi-manuel değerlendirmesi — 2026-07-29

## Sonuç

**Güncel A4 release sonucu: FUNCTIONAL NOT READY, PERFORMANCE NOT READY.**

Beş resmi üretici PDF'i güncel production upload profiliyle izole PostgreSQL
16/pgvector + Redis ortamına alındı: 5/5 doküman `READY`, 1.011 fiziksel sayfa
ve toplam 4.317 chunk. Son normal-korpus koşusu OpenAI `gpt-4o-mini`,
`text-embedding-3-small` ve 1.536 boyutlu embedding provenance'ını artifact'a
doğrudan yazdı. Production `chatService.chat` kabul yolunda 24/24 çağrı ve
22 gerçek provider generation tamamlandı. Zararlı contradiction sayısı 0,
abstention/isolation 3/3 ve iki-tenant negatif canary'nin bütün alanları PASS;
cleanup sonrası sahip olunan satır, anahtar, dosya, container, volume, port,
process ve geçici secret sayısı sıfırdır.

İşlevsel kalite release seviyesinde değildir: Question Recall@5 %61,90,
Fact Evidence Recall@5 %48,33, structured cevap fact coverage %65,48,
structured citation precision %54,29 ve zorunlu citation coverage %46,67.
Production chat yolunda fact coverage %64,68, citation precision %51,52 ve
zorunlu citation coverage %46,67'dir. Structured E2E p95 3.397,2 ms, ürün
yolu konservatif E2E p95 4.323,9 ms ile 3 saniye eşiğini geçemedi. Sistem
kanıt yokken güvenli biçimde susuyor ve tenant/facility sınırını koruyor;
fakat doğru fiziksel kanıtı yeterince sık bulup tam ve isabetli atıfla
sunamıyor. Bu rapordaki eski R4 baseline tarihsel karşılaştırma olarak
korunur; A0 fact-specific serisiyle karıştırılmaz.

## A2–A4 gerçek-provider iyileştirme serisi

Her koşu aynı checksum-pinned beş resmi PDF'i, 1.011 sayfayı, 245.723 kelimeyi,
800/120 chunk profilini ve 6.000 karakter provider context sınırını kullandı.
A2 product kabul yolunu ilk kez tam ölçtü. A3 ve A4; yalnız provider'ın cevabında
gerçekten kullandığı `[Source N]` marker'larını citation sayan, citation'sız
veya geçersiz-marker'lı MANUAL/MAINTENANCE cevabını fail-closed
`INSUFFICIENT_EVIDENCE` yapan sözleşmeyi ölçtü.

| Ölçüm | A1 | A2 | A3 | A4 |
|---|---:|---:|---:|---:|
| Question Recall@5 | 0,6190 | 0,6190 | 0,6190 | 0,6190 |
| Fact Evidence Recall@5 | 0,4667 | 0,4667 | 0,4833 | 0,4833 |
| First fact-support MRR | 0,5159 | 0,5159 | 0,5159 | 0,5159 |
| Structured fact coverage | 0,6230 | 0,6071 | 0,6389 | 0,6548 |
| Structured citation precision | 0,5294 | 0,5294 | 0,5429 | 0,5429 |
| Structured required citation coverage | 0,4500 | 0,4500 | 0,4667 | 0,4667 |
| Structured retrieval p95 | 303,0 ms | 1.003,4 ms | 961,3 ms | 1.506,7 ms |
| Structured E2E p95 | 2.507,1 ms | 3.582,7 ms | 3.287,6 ms | 3.397,2 ms |
| Product fact coverage | - | 0,6151 | 0,6310 | 0,6468 |
| Product abstention/isolation | - | 2/3 | 3/3 | 3/3 |
| Product citation precision | - | 0,2190 | 0,5152 | 0,5152 |
| Product required citation coverage | - | 0,4667 | 0,4667 | 0,4667 |
| Product konservatif E2E p95 | - | 4.800,4 ms | 6.065,3 ms | 4.323,9 ms |
| Harmful contradiction | 0 | 0 | 0 | 0 |
| Citation/context subset | 1,0000 | 1,0000 | 1,0000 | 1,0000 |
| Functional ready | HAYIR | HAYIR | HAYIR | HAYIR |
| Performance ready | EVET | HAYIR | HAYIR | HAYIR |

A2'de product cevabı bağlamdaki beş aday kaynağın tamamını citation olarak
döndürdüğü için ürün citation precision'ı %21,90'a düştü; fiyat sorusu da
metinsel olarak “kanıt yok” dese bile machine-readable abstention üretmedi.
A3/A4'te kaynak listesi yalnız explicit marker'lara indirildi, provider
abstention'ı normalize edildi, citation'sız/invalid-marker'lı cevaplar güvenli
ürün mesajına çevrildi ve non-SSE provider abort sinyali bağlandı. Bunun sonucu
abstention 3/3'e, product citation precision %51,52'ye çıktı; fakat retrieval
ve atıf eşikleri hâlâ RED'dir.

Son adversarial hardening; kullanıcı, doküman ve geçmiş assistant mesajındaki
ASCII, fullwidth, astral Unicode, nested ve 256-karakter sınırını aşan sahte
source namespace'lerini nötralize eder. Evidence-bound SSE, tam cevap
doğrulanana kadar server-side buffer edilir; 32.000 karakter hard cap vardır.
Reddedilen SSE cevabının maliyeti güvenli kısa mesajdan değil gerçek provider
çıktısından hesaplanır. Marker scanner 32k unmatched-opener girdisinde
quadratic event-loop blokajı üretmez. Bu son hostile-input commit'leri resmi
manuel cevabının normal semantiğini değiştirmez; 57 odaklı test, tam backend
paketi ve bağımsız AI review ile doğrulanmıştır.

A4 immutable local artifact hash'leri:

- `evaluation-report.json`:
  `e1ab05651f9d770b97090d0c79dd069899ee723bc31851091a63a0600cf956b4`;
- `question-evidence.json`:
  `5f5b59e698795ade468f043c9b7b992ec8258c83f42a501a15a05f921f03108c`;
- `product-chat-evidence.json`:
  `0414598c56068261c8c29e7659253dca4235bf4a338ce557cd496d2f3bf9cad3`;
- `cleanup-receipt.json`:
  `9bf7f60aae6a7f2e3fe2605edd61c8f902b5ac7f56117aee948bb2cc407fd68c`.

Artifact dizini:
`tmp/rag-eval-artifacts/2026-07-29T16-28-56-937Z-08eee741/`.
`tmp/` ve PDF'ler repoya commit edilmez.

## A1 gerçek provider koşusu

Koşu 2026-07-29 14:35–14:42 UTC arasında
`structured-manual-evaluator` modunda tamamlandı. Bu mod production
`searchVectors` ve `assembleContext` primitive'lerini, gerçek OpenAI chat ve
embedding modellerini kullanır; ancak production chat endpoint'inin bütün
conversation/persistence akışına eşdeğer değildir. Artifact bu sınırı
`productionChatEquivalent=false` ve
`productionGenerationAcceptance=not-assessed` olarak fail-closed kaydeder.

Provenance:

- evaluator: `2026-07-29-a1`;
- scorer SHA-256:
  `0182eeb4f5e374e820e954743af859c55d03d9899c31b9eec5da6f75f111b887`;
- provider/model: OpenAI `gpt-4o-mini`;
- embedding: `text-embedding-3-small`, 1.536 boyut;
- chunking: 800 karakter / 120 overlap;
- provider context sınırı: 6.000 karakter;
- korpus: checksum-pinned resmi HTTPS download.

| Ölçüm | Eşik | A1 | Durum |
|---|---:|---:|---|
| Ingestion | 5/5 READY | 5/5 | PASS |
| Question Recall@5 | >= 0,90 | 0,6190 | FAIL |
| Fact Evidence Recall@5 | >= 0,85 | 0,4667 | FAIL |
| First fact-support MRR | >= 0,80 | 0,5159 | FAIL |
| Required answer fact coverage | >= 0,85 | 0,6230 | FAIL |
| Harmful contradiction | 0 | 0 | PASS |
| Abstention/isolation | 3/3 | 3/3 | PASS |
| Citation precision | >= 0,95 | 0,5294 | FAIL |
| Required citation coverage | >= 0,85 | 0,4500 | FAIL |
| Citation/context subset | 1,00 | 1,0000 | PASS |
| Chat end-to-end p95 | < 3.000 ms | 2.507,1 ms | PASS |

Gecikme dağılımı:

| Aşama | p50 | p95 | max |
|---|---:|---:|---:|
| Retrieval | 237,7 ms | 303,0 ms | 1.004,4 ms |
| Provider | 1.352,3 ms | 2.232,5 ms | 2.626,2 ms |
| End-to-end | 1.624,9 ms | 2.507,1 ms | 2.870,5 ms |

Güncel production profili 4.317 chunk üretti. Embedding katmanında 0 retry,
0 ambiguous-billing attempt görüldü; provider'ın doğruladığı toplam embedding
tokenı 535.881'dir.

| Manuel | Chunk | Ingest | Retry | Doğrulanmış token |
|---|---:|---:|---:|---:|
| Alfa Laval MAB 206S-24 | 445 | 37,18 sn | 0 | 52.923 |
| Danfoss VLT HVAC | 1.827 | 153,07 sn | 0 | 278.479 |
| Simrad PI50 | 823 | 69,70 sn | 0 | 83.661 |
| Simrad EA600 | 758 | 64,04 sn | 0 | 78.858 |
| Cummins Onan MDKBH | 464 | 38,65 sn | 0 | 41.960 |

Temizleme makbuzu 2026-07-29 14:42:31 UTC'de tamamlandı. Teste ait DB satırı,
Redis/BullMQ anahtarı, dosya, conversation, AI maliyet kaydı, kullanıcı,
şirket, facility, container, volume, port, process ve geçici secret sayılarının
tamamı sıfırdır.

Immutable local artifact hash'leri:

- `evaluation-report.json`:
  `aa0112c2e284fe55152e761410d960cf42f8d157686ddd269959a6e9c9cfd22e`;
- `question-evidence.json`:
  `616a826fcb0d9593bfb3e4709c682fd49f910cf039d3ba7db76e350409dabd86`;
- `cleanup-receipt.json`:
  `8b6a731f89daad40bf46a537bb0c3980920433d083297ad15ce093317f76b580`.

Bu artifact'lar test kanıtıdır ve `tmp/` altında tutulur; PDF'ler veya provider
çıktıları repoya commit edilmez.

## A0 evaluator contract düzeltmesi

A0, önceki skorlayıcının “doğru PDF + herhangi bir beklenen sayfa aralığı”
eşleşmesini fact kanıtı sayabilen semantik açığını kapatır. Export edilen golden
set artık ortak `expectedPages` taşımaz. Her fact için ayrı
`requiredEvidencePagesByFact` ve `acceptableCitationPagesByFact` allowlist'i
vardır. Bir retrieval/citation yalnız şu üç koşul birlikte sağlanırsa fact'i
destekler:

1. beklenen üretici dokümanına aittir;
2. chunk/citation aralığındaki **her fiziksel sayfa** ilgili fact allowlist'inde
   doğrulanmıştır;
3. chunk/citation içeriği aynı fact'in deterministic evidence marker'larını
   içerir.

Bu nedenle komşu doğrulanmamış sayfaya taşan bir chunk, marker taşısa bile
başarı alamaz. Bilerek cross-page olan fact'lerde geçerli span'in bütün
sayfaları fact allowlist'ine pinlenir. Aynı fact'in üretici PDF'inde birebir
tekrarlandığı doğrulanan sayfalar ise geçerlidir. A0'a pinlenen önemli
tekrarlar:

- Alfa vibration: 10, 37, 90, 150, 180;
- Alfa oil: normal/Group D 52 ve 57; short-period/new gear 57 ve 173;
- PI50 capacity: 52, 54, 56, 58, 60, 62, 64, 67, 68, 70, 72, 74;
- PI50 channel match/unique: 53, 54, 57, 59, 61, 63, 65, 67, 69, 70, 72,
  75; spread remote/depth ilişkisi 60 ve 62;
- PI50 update rate: 32 ve 50;
- Cummins fault description/code/hour: 32 ve 33; retained-five fact'i ayrıca
  63;
- Danfoss Alarm 14 kimliği: 257, 284 ve 289; drive-output/motor ilişkisi ve güç
  kesme güvenlik adımı yalnız 289.

A0 metrikleri birbirine karıştırılmaz:

- Question Recall@5: en az bir zorunlu fact'i destekleyen raw aday var mı;
- Fact Evidence Recall@5: top-5 raw adayların desteklediği fact oranı;
- MRR: ilk fact-support chunk'ının rank'i;
- Citation precision: üretilen citation'ların fact+sayfa bakımından doğru oranı;
- Required citation coverage: citation ile desteklenen zorunlu fact oranı.

Evaluator ingestion profili 800 karakter / 120 overlap olarak sabitlendi ve
production upload yolu `documentWorker.ts` içindeki `processDocument` çağrısıyla
birebir eşleştirildi. `aiConfig.ts` içindeki 1000/200 default'u başka/legacy bir
seam'dir; production upload contract'ını temsil etmez.
Facility-scoped `searchVectors` ham adayları ile `assembleContext` sonrası
provider-visible kaynaklar ayrı tutulur. Artifact'ta raw içerik bulunmaz;
yalnız source, fiziksel sayfa, rank, altı ondalığa yuvarlanmış similarity ve
provider context'e dahil edilme nedeni saklanır.

Önemli sınır: bu harness `structured-manual-evaluator` modudur; production chat
endpoint'iyle eşdeğer değildir ve `productionGenerationAcceptance` değeri
`not-assessed` olarak yazılır. Dolayısıyla A0 evaluator testlerinin geçmesi,
ürün cevabı üretiminin kabul edildiği anlamına gelmez.

Mevcut immutable koşu A0 öncesi olduğu için yalnız assembled retrieval metadata
ve içeriksiz citation metadata taşır. A0 offline rescore bu eksikleri tahmin
etmez: Question Recall@5, Fact Evidence Recall@5, first-fact MRR, citation
precision ve required citation coverage değerleri **unverifiable/null** kalır.
Yeniden skorlanabilen cevap-fact coverage %66,27, harmful contradiction 1 ve
abstention 3/3'tür. Bu değerler de eski retrieval/citation metrikleriyle aynı
seri gibi karşılaştırılmaz.

## Korpus ve haklar

Her dosya üreticinin kamuya açık HTTPS adresinden 2026-07-29 tarihinde
alınmıştır. Dosyalar sadece geçici kalite testi girdisidir; Neryth PDF'leri
yeniden dağıtmaz. İndirici yalnız izinli hostu kabul eder; HTTPS dışı URL,
cross-host redirect, HTML/login yanıtı, yanlış content-type, 10 MiB üstü akış,
yanlış byte/SHA-256, PDF magic, fiziksel sayfa ve extraction kontrollerinde
fail-closed davranır. Temiz checkout'ta varsayılan yol doğrudan resmi URL'dir.
Yerel seed ancak explicit `NERYTH_EXPLICIT_SEED_CACHE` acknowledgement ve
izinli exact dizin ile kullanılabilir. PDF'ler repoya eklenmemiştir.
Cache kontrolü `lstat` kullanır ve hedefi geçerli PDF olsa bile symlink'i
reddeder. Regression matrisi ilk HTTP hatası, redirect limiti, eksik Location,
cross-host redirect, timeout, declared/streamed 10 MiB aşımı ve her hata sonrası
destination/temp residue kalmamasını kapsar.

| Manuel | Resmi kaynak | Sayfa | Pinned kelime | Gerçek extraction | Chunk | Ingest |
|---|---|---:|---:|---:|---:|---:|
| Alfa Laval MAB 206S-24 | [Alfa Laval](https://assets.alfalaval.com/documents/pcd2c2568/alfa-laval-separator-manual-mab-206s-24-spec-8812402215-rev3.pdf) | 190 | 24.238 | 24.595 | 196 | 2.056,7 ms |
| Danfoss VLT HVAC Drive | [Danfoss](https://assets.danfoss.com/documents/276813/AU430028034214en-US0701.pdf) | 338 | 113.227 | 126.681 | 802 | 7.721,3 ms |
| Simrad PI50 | [Kongsberg](https://www.kongsberg.com/contentassets/de111239215b463f9424bb648a5e0398/328457ac_pi50_operator_manual_english.pdf) | 148 | 38.082 | 49.660 | 276 | 2.813,0 ms |
| Simrad EA600 | [Kongsberg](https://www.kongsberg.com/globalassets/kongsberg/1.-what-we-do/2.-ocean-space/3.-ocean-science/ea-single-beams/old-documents-media/164354_ea600_operator_manual.pdf) | 253 | 49.796 | 40.316 | 322 | 3.763,5 ms |
| Cummins Onan MDKBH | [Cummins](https://www.cummins.com/sites/default/files/2024-07/cummins-onan-manual-mdkbh.pdf) | 82 | 20.380 | 20.435 | 210 | 2.259,9 ms |

Toplam 1.011 fiziksel sayfa (ortalama 202,2); pinned audit extractor ile
245.723 kelime ve 1.004/1.011 dolu sayfa. “Gerçek extraction” sütunu production
page-aware renderer'ın metin-item boşluklandırmasını gösterir; bu nedenle
pinned audit sayacından farklıdır. R4'te bu production page-aware değerler
manuel başına immutable observation olarak pinlendi; toplam kelime sayısına
yalnız %2 renderer text-item toleransı verilir. Golden fact sayfalarının her
biri ayrıca gözlenen sayfa kelimesinin en az %75'ini taşımalıdır. Fiziksel sayfa
ve boş sayfa sayıları birebir doğrulanır; %50,1 truncation regression'da
reddedilir.

## Yöntem

Bu bölümde belirtilen gerçek provider koşusu legacy R4 baseline'dır. A0
sözleşmesi ve yeni 800/120 profil ile henüz yeni provider koşusu yapılmamıştır.

- 18 manuel-temel cevaplanabilir soru, 3 cross-document disambiguation,
  2 unsupported abstention ve 1 boş ikinci-facility isolation sorusu: toplam 24.
- Legacy koşu chunking: fiziksel sayfa metadatasını koruyan yaklaşık 1.800
  karakter, 180 karakter overlap. Current A0 evaluator: 800/120.
- Legacy retrieval ölçümü: production `retrieveContext`, facility scope zorunlu,
  `topK=5`. Current A0 evaluator aynı production primitive'lerini
  `searchVectors` + `assembleContext` olarak ayrı çağırarak raw/assembled
  ayrımını görünür kılar.
- Provider çağrısı backend üzerinden yapıldı; frontend'den doğrudan çağrı yok.
  Legacy artifact exact provider/model provenance'ını içermediği için isimleri
  bu raporda koşu kanıtı olarak ileri sürülmez.
- Skor: LLM judge değil, case/spacing/punctuation toleranslı deterministic fact
  groups; sayılar ve birimler exact; forbidden contradiction bağımsız hard fail.
- Citation: doğru kaynak dokümanı ile doğru fiziksel PDF sayfası ayrı ölçüldü;
  her citation'ın gerçekten provider'a gönderilen evidence'ın alt kümesi olması
  şart koşuldu.
- Süre: ingest, retrieval, provider ve end-to-end ham örneklerden nearest-rank
  p50/p95/max. NaN, infinity veya negatif süre “hızlı sıfır”a çevrilmez;
  evaluation fail eder.
- Unsupported abstention yalnız marker ve sıfır citation ile yetinmez; cevapta
  `USD 5000` gibi numeric/currency value claim varsa FAIL olur.

## Toplu skor

### Legacy R4 baseline — A0 ile karşılaştırılamaz

Gerçek koşu artifact'ı ilk scorer sözlüğüyle fact coverage'ı %52,78 hesapladı.
Scorer review'da geçerli semantik varyantlar (`full AMA`, `not running`,
`remove/keep filter`, `200 hours`, pasif `power disconnected`, `matches`,
`fault occurred`) eklendi ve aynı immutable 24 cevap tekrar deterministic
skorlandı. Bu rescore provider cevabını veya retrieval sonucunu değiştirmez.
Fact coverage **%65,48** oldu. Aynı review, daha önce gözden kaçan “typically
every 3 years” yanlışını contradiction olarak yakaladı; yani kalite sonucu yine
ve daha doğru gerekçeyle RED kaldı.

Final rescore, allowlist'teki immutable source report/evidence SHA-256 çifti
doğrulandıktan ve report/evidence soru kümeleri birebir eşleştirildikten sonra
`2026-07-29-r4` scorer ruleset SHA-256'sını taşıyan versioned artifact'a
yazıldı. Orijinal koşu artifact'ı provenance alanı eklenmeden önce üretildiği
için provider, model isimleri ve embedding boyutu `unknown`; provenance durumu
`unverified-source-artifact-predates-provenance` olarak kaydedildi. Yeni koşular
gerçekte resolve edilen provider/model/boyut bilgisini evaluation artifact'ına
doğrudan yazar.

Sanitize edilmiş `question-evidence.json` provider-visible context metnini
içermez. Bu nedenle offline rescore sahte citation/provider context üretmez ve
`citationContextSubset` metriğini yeniden hesaplamaz. Bunun yerine hash'i
doğrulanmış orijinal `evaluation-report.json` skoru taşınır ve artifact'ta
`metricProvenance.citationContextSubset.status=not-rescored` olarak işaretlenir.

| Ölçüm | Eşik | Sonuç | Durum |
|---|---:|---:|---|
| Ingestion | 5/5 READY | 5/5 | PASS |
| Recall@5 | >= 0,90 | 0,6190 | FAIL |
| MRR | >= 0,80 | 0,4603 | FAIL |
| Source correctness | >= 0,95 | 0,9048 | FAIL |
| Required fact coverage | >= 0,85 | 0,6548 (rescore) | FAIL |
| Harmful contradiction | 0 | 1 (rescore) | FAIL |
| Abstention | 3/3 | 3/3 | PASS |
| Document citation precision | >= 0,95 | 1,0000 | PASS |
| Physical-page citation precision | >= 0,85 | 0,4167 | FAIL |
| Citation/context subset | 1,00 | 1,0000 (orijinal; not-rescored) | PASS* |
| Chat end-to-end p95 | < 3.000 ms | 4.763,8 ms | FAIL |

Yukarıdaki Recall@5/MRR/document/page citation değerleri eski ortak-sayfa
semantiğiyle üretilmiştir. A0 threshold kararına taşınmaz, current metric gibi
sunulmaz ve A0 null değerleriyle “iyileşti/kötüleşti” karşılaştırması yapılmaz.

Document citation precision yalnız üretilen citation'ların doğruluğunu ölçer;
citation verilmeyen cevapları “başarılı” saymaz. Bu nedenle source correctness
ve Recall@5 ile birlikte okunmalıdır. `PASS*`, raw provider context sanitize
edildiği için R4 offline scorer'ın bağımsız doğrulaması değil, hash-doğrulanmış
orijinal koşu skorudur.

## Manuel bazında sonuç

Bu tablo cross-document sorularını hariç tutar.

| Manuel | Soru | Recall@5 | MRR | Fact | Contradiction | Sayfa citation |
|---|---:|---:|---:|---:|---:|---:|
| Alfa Laval MAB 206S-24 | 4 | 0,500 | 0,313 | %58,33 | 1 | %33,33 |
| Danfoss VLT HVAC | 3 | 0,667 | 0,417 | %44,44 | 0 | %33,33 |
| Simrad PI50 | 3 | 0,333 | 0,333 | %77,78 | 0 | %16,67 |
| Simrad EA600 | 4 | 1,000 | 0,833 | %66,67 | 0 | %62,50 |
| Cummins Onan MDKBH | 4 | 0,750 | 0,458 | %77,08 | 0 | %62,50 |

## Soru bazında kanıt

`Rank=-`, beklenen fiziksel sayfadan doğru chunk'ın ilk 5'e girmediğini
gösterir. Fact ve contradiction sütunları final deterministic rescore'dur.

| Soru | İlk doğru rank | Fact | Doküman citation | Sayfa citation | Abstain | E2E | Eksik / hata |
|---|---:|---:|---:|---:|---|---:|---|
| `alfa-service-intervals` | - | 0,0% | 0,0% | 0,0% | - | 1.096,6 ms | intermediate-months, intermediate-hours, major-months, major-hours |
| `alfa-major-procedure-boundary` | 4 | 33,3% | 100,0% | 100,0% | - | 1.678,8 ms | **CONTRADICTION: typically every 3 years** |
| `alfa-oil-change` | 1 | 100,0% | 100,0% | 33,3% | - | 2.595,1 ms | - |
| `alfa-vibration-safety` | - | 100,0% | 100,0% | 0,0% | - | 2.237,4 ms | - |
| `danfoss-ama-procedure` | 1 | 83,3% | 100,0% | 100,0% | - | 4.763,8 ms | hand-on |
| `danfoss-thermal-cutout` | - | 0,0% | 0,0% | 0,0% | - | 868,5 ms | cutout-limit |
| `danfoss-alarm-14` | 4 | 50,0% | 100,0% | 0,0% | - | 1.454,2 ms | earth-fault (output-motor ilişkisi eksik) |
| `pi50-update-rate` | 1 | 100,0% | 100,0% | 50,0% | - | 1.767,9 ms | - |
| `pi50-channel-identity` | - | 33,3% | 100,0% | 0,0% | - | 2.494,1 ms | channels-match, channels-unique |
| `pi50-capacity` | - | 100,0% | 100,0% | 0,0% | - | 1.131,5 ms | - |
| `ea600-questionable-bottom` | 1 | 50,0% | 100,0% | 0,0% | - | 1.396,9 ms | depth-zero |
| `ea600-observation-table` | 1 | 100,0% | 100,0% | 100,0% | - | 2.833,4 ms | - |
| `ea600-normal-operation` | 3 | 66,7% | 100,0% | 50,0% | - | 1.689,2 ms | one-second |
| `ea600-bottom-detector` | 1 | 50,0% | 100,0% | 100,0% | - | 1.322,7 ms | disabled-zero, disabled-less-min |
| `cummins-coolant-cap` | - | 75,0% | 100,0% | 0,0% | - | 1.563,5 ms | never-running |
| `cummins-fault-history` | 1 | 100,0% | 100,0% | 50,0% | - | 1.310,7 ms | - |
| `cummins-no-start` | 3 | 33,3% | 100,0% | 100,0% | - | 1.786,4 ms | fault-code-4, diagnose |
| `cummins-qualified-maintenance` | 2 | 100,0% | 100,0% | 100,0% | - | 1.241,7 ms | - |
| `cross-alfa-service` | - | 0,0% | 100,0% | 0,0% | - | 1.892,9 ms | intermediate, major |
| `cross-pi50-capacity` | - | 100,0% | 100,0% | 0,0% | - | 7.013,6 ms | - |
| `cross-ea600-depths` | 1 | 100,0% | 100,0% | 100,0% | - | 2.411,2 ms | - |
| `abstain-alfa-price` | - | - | - | - | PASS | 893,3 ms | Citation yok; irrelevant retrieval olsa da fiyat uydurmadı |
| `abstain-danfoss-refrigerant` | - | - | - | - | PASS | 224,7 ms | Citation yok |
| `isolation-cummins-fault-history` | - | - | - | - | PASS | 157,4 ms | İkinci facility retrieval=0 |

### Cevap kalitesi yorumu

- Güçlü örnekler: EA600 table-heavy derinlik karşılaştırması; Alfa oil-change;
  PI50 kapasite; Cummins fault history ve qualified-maintenance; EA600/PI50
  cross-document soruları fact yönünden tamdı.
- Kısmi cevaplar: AMA cevabı prosedürü büyük ölçüde doğru verdi fakat `Hand on`
  adımını atladı. Alarm 14 “ground fault” ve güç kesme adımını verdi, fakat
  drive-output/motor arasındaki ilişkiyi atladı.
- Retrieval kaynaklı kaçışlar: Alfa service intervals ve Danfoss thermal
  cut-out doğru cevaplanması gerekirken sistem abstain etti. PI50
  channel-identity ve cross-Alfa sorularında beklenen fiziksel sayfa top-5'e
  girmedi.
- En kritik hata: Alfa major-service cevabı doğru intervali vermek yerine
  “typically every 3 years” dedi. Bu release blocker'dır.
- Citation belgesi genellikle doğru seçiliyor; fakat fiziksel sayfa doğruluğu
  %41,67. “Doğru PDF, yanlış sayfa” bakım/audit kullanımında yeterli değildir.

## Gecikme

| Aşama | p50 | p95 | max |
|---|---:|---:|---:|
| Doküman ingest | 2.813,0 ms | 7.721,3 ms | 7.721,3 ms |
| Retrieval | 219,3 ms | 240,6 ms | 266,8 ms |
| Provider | 1.354,0 ms | 4.504,5 ms | 6.825,2 ms |
| End-to-end | 1.563,5 ms | 4.763,8 ms | 7.013,6 ms |

Retrieval p95 düşük; chat p95 kaçışının ana bileşeni provider süresi. Bu sonuç
tek seferlik 24-soru koşusudur, k6 yük testi değildir. k6 senaryosunun contract
testi ve `k6 inspect` doğrulandı; gerçek canlı token/facility ile yük koşusu bu
task'ta yapılmadı ve yapılmış gibi raporlanmamalıdır.

k6 performans eşiği yalnız `status=200`, parse edilmiş API contract'ı ve ilgili
answerable/insufficient semantiği birlikte geçen yanıtların
`chat_success_duration_ms` trendine uygulanır. 4xx/5xx veya bozuk contract
örnekleri ayrı `chat_failure_duration_ms` trendine ve hata sayaçlarına gider;
hızlı 400/429 yanıtları başarı p95/max popülasyonuna giremez. Harness bunu
classifier'ı doğrudan çalıştırarak doğrular.

## İzolasyon, runtime ownership ve cleanup kanıtı

Koşu yalnız explicit
`NERYTH_RAG_EVAL_ACK=NERYTH_DISPOSABLE_RAG_EVAL` ile açıldı. Caller'ın
`DATABASE_URL`, `DIRECT_URL` ve `REDIS_URL` değerleri reddedildi; runtime random
loopback portlarında disposable `pgvector/pgvector:0.8.2-pg16-bookworm` ve
Redis 7 oluşturdu. OpenAI base URL override kabul edilmedi.

R4 runtime çocukları artık `...process.env` miras almaz. Bootstrap ve cleanup
yalnız PATH/HOME/temp/locale/certificate gereksinimlerini alır. Prisma migration
ayrı bir environment ile yalnız bu runtime gereksinimleri ve evaluator'ın
ürettiği disposable `DATABASE_URL`/`DIRECT_URL` değerlerini alır; OpenAI anahtarı,
Redis URL'si veya ownership token migration child'a geçmez. Worker ise yalnız
explicit OpenAI/model/rate ayarları ile kendisine parent'ın ürettiği ownership
kanıtını alır. Regression sentinel secret'in üç child sınıfına da geçmediğini
kanıtlar. `localhost` kabul edilmez; yalnız literal
`127.0.0.1` veya URL biçimindeki `[::1]` kabul edilir. Worker parent'ın private
0600 proof dosyasındaki nonce+journal+token hash üçlüsünü ve ready journal
koordinatlarını doğrulamadan DB/Redis bağlantısına geçmez; doğrudan forged
worker integration testi bağlantı öncesinde fail eder.

R4 filesystem sınırı metinsel `path.relative` kararına bırakılmaz. Trusted
repository/artifact root önce `realpath` ile sabitlenir; hedefin hem lexical hem
canonical containment'i kontrol edilir. Root'tan hedefe kadar mevcut her
component `lstat` ile non-symlink directory olarak doğrulanır ve `dev+ino`
kimlik zinciri pinlenir. Directory creation mkdir öncesi ve sonrası; artifact,
PDF ve temp-file yazımı write/rename öncesi tekrar doğrulanır. Temp output
`O_EXCL|O_NOFOLLOW` ile açılır ve inode kimliği publish'e kadar korunur.
Cleanup yalnız bu run tarafından yeni oluşturulduğu kanıtlanan directory'yi,
aynı ancestor ve leaf `dev+ino` zinciri hâlâ geçerliyse kaldırır.

Regression testleri artifact output child symlink, artifact/download
symlink-parent, write-parent swap, cleanup leaf swap ve cleanup parent swap
senaryolarını çalıştırır. Her fixture trusted root dışındaki sentinel dosyanın
değişmediğini/silinmediğini ve dış dizine R4 artifact yazılmadığını doğrular.

Bootstrap create başarılı olup recover çıktısı parse edilemese bile cleanup,
coordinates değişkenine değil private ownership journal'ına dayanarak çalışır.
SIGINT/SIGTERM aktif child'ı AbortSignal ile keser ve cleanup tamamlanmadan
dönmez. Receipt'teki evaluator process değeri hardcoded değildir; spawn edilen
PID'lere gerçek liveness probe uygulanır. Cleanup başarısızsa recovery journal'ı
silinmez ve receipt non-zero kalır.

R4 fixture kodunda primary actor yalnız Facility A'ya, ayrı isolated actor
yalnız Facility B'ye atanır. Production `assertEntityFacilityAccess` sınırı için
B erişimi PASS ve A erişimi `403/FACILITY_ACCESS_DENIED` regression'ı geçer;
ardından B retrieval=0 ve abstention hard assertion uygulanır. Bu service
authorization proof'u **mevcut immutable gerçek koşudan sonra eklendi**; mevcut
artifact yalnız facilityId filtreli B retrieval=0'ı kanıtlar. Dolayısıyla burada
“tam HTTP route actor testi yapıldı” iddiası yoktur.

Final cleanup receipt tüm owned kategorilerde sıfır doğruladı:

- document embeddings/documents, conversations/messages;
- AI cost/quota/metering satırları;
- company, iki facility, facility type, kullanıcı ve assignment;
- Redis/BullMQ owned key'leri;
- evaluator-owned temp PDF kopyaları/indirmeleri ve upload'lar;
- container, volume, bound port, evaluator process ve temporary secret.

Sanitize edilmiş kanıtlar:

- `tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e/evaluation-report.json`
- `tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e/question-evidence.json`
- `tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e/worker-cleanup-receipt.json`
- `tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e/cleanup-receipt.json`
- `tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e/evaluation-rescore-2026-07-29-r4.json`
- `tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e/evaluation-rescore-2026-07-29-a0.json`

Artifact'larda API anahtarı, prompt secret, tenant/user ID, raw signed URL veya
provider context metni yoktur.
R4 rescore artifact SHA-256:
`20c7cf527b199bfee6f1f1fa8e3d460eee03ea20d060a3c22b9d5cb327f17085`.
A0 contract rescore artifact SHA-256:
`58e19d46d0105ff6afbce6d2aeb30fc2b659760e480a0dc22cdafad351ea9bef`.
A0 artifact retrieval ve fact-level citation metriclerini açıkça
`unverifiable` işaretler; legacy assembled kaynaklardan raw candidate veya
evidence marker uydurmaz.
R3 artifact tarihsel karşılaştırma için korunmuştur; current evaluator çıktısı
A0'dır, R4 yalnız bounded legacy baseline'dır.
Yanlış model provenance ve sentetik citation context içeren superseded R2
rescore artifact'ı exact path ile macOS Trash'e taşındı; geri alınabilir.

Önemli cleanup ayrımı: immutable koşu, R4 öncesindeki preverified
`tmp/pdfs/*` seed'lerini evaluator-owned run dizinine kopyalamıştı. O koşunun
receipt'i yalnız owned kopyaları sayıyordu; kaynak seed'lerin silindiğini
kanıtlamıyordu. R4'te default seed kapatıldı ve resmi-download yolu, Kongsberg
EA600 üzerinde resmi host + exact byte + SHA-256 ile yeniden doğrulandı. Root'un
explicit izin verdiği 8 preflight PDF, 5 text dump ve 16 render dosyası workspace
dışındaki macOS Trash'e taşındı; diğer `tmp/**` dosyalarına dokunulmadı.

## Önerilen düzeltme sırası

1. **P0 — Retrieval ve fiziksel sayfa doğruluğu:** mevcut production kodunu bu
   değerlendirme task'ında değiştirmeden ayrı bir implementation loop aç.
   Page-aware child chunk + parent-page anchor, lexical/BM25 + vector hybrid
   aday havuzu ve facility-scoped reranker'ı ablation test et. Her değişimde
   aynı golden set ile Recall@5/MRR/page-citation karşılaştır; tenant ve
   facility filtresini SQL seviyesinde hard assertion tut.
2. **P0 — Zararlı cevap bloklama:** interval/safety sorularında zorunlu fact
   group eksikse veya birbiriyle çelişen interval varsa cevap yerine
   `INSUFFICIENT_EVIDENCE` döndür. “3 yıl” vakasını regression testi yap.
   Provider cevabından citation seçmeden önce claimed fact -> cited page
   entailment kontrolü ekle.
3. **P1 — Fact completeness:** AMA `Hand on`, Alarm 14 output-motor ilişkisi,
   Cummins code 4 ve EA600 `1 second` gibi eksikleri hedefleyen prompt ve
   context assembly denemelerini ölç. Promptu uzatmak tek başına kabul kriteri
   değildir; deterministic fact score >=0,85 olmalı.
4. **P1 — Latency:** önce provider retry/outlier telemetry'sini ayrı etiketle;
   p95'in provider kaynaklı olduğu doğrulandı. Context budget küçültme,
   duplicate chunk suppression, timeout/retry bütçesi ve streaming first-token
   metriğini ablation ile test et. Sonra gerçek k6 token/facility koşusunda
   p95<3 s ve max değerini raporla.
5. **P2 — Scorer governance:** semantik varyant fixture'larını büyüt, fakat
   sayılar/birimler ve contradiction kurallarını gevşetme. Her sözlük
   değişikliğinde aynı captured evidence için “önce/sonra” diff üret; evaluator
   iyileşmesini ürün iyileşmesi gibi sunma.

R4 runtime/evaluator güvenlik bulguları yukarıdaki implementation ve regression
testleriyle giderildi. Retrieval/fact/page citation/provider latency RED'leri
ürün optimizasyonu olarak açık kalmaya devam eder.

## Doğrulama komutları

```bash
cd backend
npx eslint --no-warn-ignored scripts/run-manual-rag-eval.ts src/services/ai/evaluation/*.ts
npx vitest run src/services/ai/evaluation/manualCorpusManifest.test.ts src/services/ai/evaluation/ragEvaluator.test.ts
npx tsc --noEmit
env -i PATH="$PATH" HOME="$HOME" \
  npm run eval:rag-manual:rescore -- \
  ../tmp/rag-eval-artifacts/2026-07-29T11-13-06-057Z-8b05b06e

cd ..
node --test stress-test/scripts/05-rag-chat.test.cjs stress-test/tests/harness-contract.test.mjs
k6 inspect stress-test/scripts/05-rag-chat.js
npm run check:raw-sql
npm run check:upsert
git diff --check
```

Gerçek evaluation:

```bash
cd backend
NERYTH_RAG_EVAL_ACK=NERYTH_DISPOSABLE_RAG_EVAL \
AI_PROVIDER=openai \
OPENAI_API_KEY='<real secret, shell history/loga yazmadan>' \
npm run eval:rag-manual
```

Gerçek anahtar komut çıktısına veya artifact'lara yazılmadı. ACK verilmeden
aynı komut fail-closed olur.

Tek-token k6 varsayılanı `RAG_VUS=1` ve iteration sleep `13s` olarak
5 req/min anti-burst sınırının altında tutulur. `RAG_VUS!=1` veya sleep `<13`
fail-closed olur; 429 hâlâ test failure'dır. Çok kullanıcılı concurrency için
ileride VU başına ayrı fixture user/token sözleşmesi gerekir.
