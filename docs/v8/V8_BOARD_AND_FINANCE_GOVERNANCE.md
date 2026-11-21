# Neryth V8 Board and Finance Governance

## 1. Yetki modeli

V8 Kurulu üç bağımsız analitik koltuktan oluşur:

- Product/Technical/Operations Owner Proxy;
- Commercial Owner Proxy;
- Hidden Finance Underwriter.

Bu ajanlar tavsiye ve red-team üretir; gerçek iki sahibin vekili değildir. Denizcilik giriş dikeyini değiştiremezler. Material karar, iki gerçek sahibin 2/2 ratifikasyonu olmadan uygulama yetkisi doğurmaz.

Finance'in “hidden” olması kriptografik gizlilik iddiası değildir. Amaç anchoring ve grup düşüncesini azaltan prosedürel körlüktür. Shared filesystem üzerinde salt paralel çalışma yeterli sayılmaz; allowlist, paket hash'i ve kontrollü reveal zorunludur.

## 2. Cycle ve değişmez kayıt

Her kurul turu `cycleRoot = docs/v8/cycles/<cycleId>` altında çalışır. Bir revizyon:

- yeni `revisionId` alır;
- önceki manifest ve karar hash'ini taşır;
- eski owner/finance dosyalarını değiştirmez;
- değiştirilmiş varsayımları ve gerekçeyi delta olarak gösterir.

Orkestratör `cycleRoot/board/packet-manifest.json` içinde her girdi dosyasının path, SHA-256, owner, createdAt ve classification alanını dondurur. PREVOTE başladıktan sonra packet değişirse tur iptal edilir ve yeni revision açılır.

## 3. State machine

Kurul akışı şu durumları izler:

`DRAFT -> INPUT_FREEZE -> INTEGRITY_GATE -> OWNER_PREVOTE -> FINANCE_REVEAL -> DELIBERATION -> APPROVED | CONDITIONAL | RETURNED | REJECTED | DEFERRED -> HUMAN_RATIFIED -> IMPLEMENTATION_AUTHORIZED`

Kurallar:

1. `INPUT_FREEZE`: Pazar, landing ve altı software planı imzalı/hash'li olmalıdır.
2. `INTEGRITY_GATE`: Traceability, claim truth, open blocker, finance allowlist ve cycle versioning doğrulanır.
3. `OWNER_PREVOTE`: İki owner birbirinin görüşünü ve Finance sonucunu okumadan oy verir.
4. `FINANCE_REVEAL`: Sealed Finance memo hash'i doğrulanır; memo ilk kez owner'lara açılır.
5. `DELIBERATION`: Her owner POSTVOTE verir ve PREVOTE'a göre değişikliği gerekçelendirir.
6. Proxy sonucu yalnız `BOARD_RECOMMENDATION` üretir.
7. `HUMAN_RATIFIED`: İki gerçek sahibin adı/kimliği, zaman damgası, karar ve koşulları kayda girer.
8. `IMPLEMENTATION_AUTHORIZED`: Ayrı ve açık insan talimatı gerekir; ratifikasyon tek başına kod yazma yetkisi değildir.

## 4. Blind Finance protokolü

Finance ajanı fresh context ile `fork_turns="none"` başlatılır. Prompt içinde yalnız aşağıdaki allowlist verilir:

- charter ve evidence contract;
- cycle market evidence ledgers ve signed `MKT-DEC`;
- anonim WTP/paid-demand kayıtları;
- teknik planların yalnız cost/capacity/dependency bölümleri;
- mevcut doğrulanmış Neryth altyapı/AI/support cost girdileri;
- owner tarafından sağlanan private cash/runway input sheet;
- güncel resmi fiyat, kur ve vergi kaynakları.

PREVOTE tamamlanana kadar allowlist dışında kalanlar:

- owner review'ları ve oyları;
- Market Manager'ın önerdiği nihai fiyat;
- landing message/copy ve CTA önerileri;
- diğer Finance yorumları;
- `cycleRoot/board/**` içindeki sealed memo dışındaki bütün dosyalar.

Orkestratör prompt ve allowlist hash'ini kaydeder. Finance çıktısı `sealedAt`, `inputHashes`, `modelVersion` ve `memoHash` taşır. Reveal zamanı `revealedAt` olarak karar kaydına yazılır. Owner PREVOTE → POSTVOTE farkı ve gerekçesi korunur.

Finance iki kez çalışabilir:

1. Sealed bağımsız model;
2. Deliberation sonrası yalnız değişen varsayımlarla recompute.

İkinci çalışma ilk modeli ezmez ve hangi hücrelerin neden değiştiğini gösterir.

## 5. Finance veri ve matematik sözleşmesi

Her fiyat/maliyet kaydı şu alanları taşır: source URL/file, source type/grade, raw native value, currency, unit, tax basis, billing period, payment timing, minimum commitment, included vessel/user/module, setup, training, migration, integration, travel/class cost, support/SLA, discount, effective date, retrieval date, freshness, normalization formula, FX source/date ve epistemic label.

Yayımlanmamış rakip fiyatı `UNPUBLISHED` veya `QUOTE_REQUIRED` olur; sayı uydurulmaz. Raporlama bazı EUR olabilir fakat native rakam korunur. Kur dönüşümü tarihli resmi ECB/TCMB kaynağına bağlanır.

Tanımlar:

- `MRR/ARR`: recurring subscription geliridir; VAT, setup, migration, travel ve diğer one-off gelirler dışarıda tutulur.
- `Cash collected`: ödeme zamanına göre nakit görünümüdür; recognized revenue'dan ayrı tutulur.
- `COGS`: müşteri kullanımına bağlı hosting, storage, AI, payment fee ve doğrudan service/support maliyetidir.
- `Contribution`: net recurring revenue eksi değişken COGS ve doğrudan vessel/customer service maliyetidir.
- `Gross margin`: `(recognized recurring revenue - recurring COGS) / recognized recurring revenue`.
- `CAC payback`: fully loaded sales/marketing CAC bölü aylık contribution; one-off onboarding geliriyle yapay kısaltılmaz.
- Founder cash draw ve founder economic salary iki ayrı satırdır; ekonomik kârlılık ikincisini de içerir.
- Runway, aylık opening cash → inflow → payroll/draw → vendor/COGS → tax/debt → capex → reserve → closing cash waterfall ile hesaplanır; yalnız `cash / average burn` kullanılmaz.

Offline maliyeti build PERT aralığı ile recurring sync/storage/support maliyetini ayırır. Class maliyeti `class-ready record tracking`, `software/type/vendor approval` ve `operator/vessel PMS acceptance` katmanlarını ayrı modeller. Support maliyeti ticket rate × AHT × loaded cost + coverage/on-call + incident reserve olarak hesaplanır; founder subsidy görünür tutulur ve iki kez sayılmaz.

## 6. Model çıktıları

Her cycle Finance klasörü en az şunları içerir:

- `competitor-pricing-ledger.csv`;
- `unit-economics-assumptions.csv`;
- `24-month-scenarios.csv`;
- `cash-waterfall.csv`;
- `pricing-and-discount-guardrails.md`;
- `finance-underwriting.md`.

Downside, base ve upside senaryoları 24 ay aylık olarak vessel/customer ramp, churn, price, discounts, payment timing, onboarding capacity, offline/class delivery, support load, AI usage, CAC, runway ve reserve içerir. Eksik private owner input varsa gerçek runway sonucu verilmez; yalnız sensitivity ve `FINANCE_INPUT_INCOMPLETE` üretilir.

Gerekli private girdiler: başlangıç cash, founder draw/payroll, mevcut gelir, vendor bills, tax/debt, satış/travel planı, support saatleri, tahsilat vadeleri ve ayrılmış reserve.

## 7. Pricing guardrail'leri

Başlangıç paket hipotezi:

- aktif vessel başına aylık recurring ücret ve dahil kullanıcı sınırı;
- ayrı one-time onboarding/data migration;
- tercihen yıllık prepay ve açık renewal;
- offline core P0 ise ek ücretli lüks özellik yapılamaz;
- premium support, integration, SSO veya özel SLA ayrı fiyatlanır;
- AI fair-use/cap ve overage davranışı açıktır.

Net price floor:

`max(target-margin floor, support-capacity floor, cash-survival floor, channel/contract floor)`

İndirim yetkisi provisional olarak:

- `0–10%`: tanımlı ticari owner bandı ve kayıt;
- `>10–15%`: iki owner 2/2 + Finance recompute;
- `>15%`: varsayılan ret, yalnız material human override.

Setup, migration, pass-through vendor/class/travel ve zaten maliyet altındaki kalemler indirime kapalıdır. Free/lifetime plan, sınırsız support, sınırsız AI ve süresiz pilot yasaktır. Paid pilot her zaman give-get içerir: fiyat, süre, vessel kapsamı, kullanıcı erişimi, veri/evidence hakkı, başarı/başarısızlık kriteri, conversion kararı ve çıkış koşulu.

## 8. Provisional finans gate'leri

Gerçek owner cash girdileriyle ratifiye edilene kadar aşağıdaki eşikler planlama guardrail'idir, doğrulanmış iş sonucu değildir:

- cost floor > evidence-backed WTP ceiling ise `FINANCE_NO_GO`;
- herhangi bir segmentte negatif per-vessel contribution varsa `FINANCE_NO_GO`;
- base post-V8 runway < 12 ay veya downside < 9 ay + reserve ise `FINANCE_NO_GO` ya da açık insan risk kabulü;
- base steady-state gross margin hedefi < %70 veya downside < %50 ise yeniden fiyat/scope;
- base CAC payback > 12 ay veya downside > 18 ay ise kanal/offer yeniden tasarımı;
- recurring support/service cost recurring revenue'nun %20'sini aşıyor ve ayrıca fiyatlanmıyorsa yeniden scope;
- offline/class/support pessimistic maliyeti fonlanmıyorsa `STOP_FINANCE`;
- ücretli talep contract'ta tanımlanan minimumu karşılamıyorsa implementation yetkisi verilmez;
- kanıtsız class/offline/AI/ROI public claim'i varsa kurul gate'i durur.

Finance yalnız source integrity, matematik, cash survival, price floor ve unit economics için stop-the-line yetkilidir; ürün/UX tie-breaker değildir.

## 9. Karar ve veto

Şunlardan biri material karardır ve 2/2 gerçek owner onayı ister:

- kullanılabilir cash'in %5'inden fazlası;
- bir founder-month'tan fazla kapasite;
- 90 günden uzun sözleşme veya yükümlülük;
- list price'ta %10'dan fazla değişiklik;
- class, security, offline, AI veya ROI public claim'i;
- zor geri alınır veri, schema, entegrasyon veya mimari kararı;
- Finance `STOP_FINANCE` override'ı.

Finance override ancak max loss, reserve, expiry, revisit date ve iki gerçek owner'ın 2/2 risk kabulüyle mümkündür. Proxy dissent silinmez.

## 10. Deadlock ve revizyon

Owner'lar ayrışırsa çoğunluk uydurulmaz. Karar kaydı şu seçeneklerden birini seçer:

- daha dar reversible pilot;
- en ayırt edici müşteri/teknik/finans deneyi;
- scope veya price recompute;
- `RETURN_FOR_REVISION`;
- `DEFER`;
- `REJECT`.

Aynı varsayım üzerinde en fazla iki review cycle yürütülür. İkinci turdan sonra aynı blocker sürüyorsa yeni kanıt veya açık insan kararı olmadan üçüncü tur başlatılmaz.

## 11. 2026-08-23 bounded evaluation ve fiyat testi kararı

**Kayıt durumu:** `OWNER_1_IMPLEMENTATION_APPROVED / OWNER_2_FINANCE_RATIFICATION_PENDING`
**Ödeme durumu:** `FINANCE_INPUT_INCOMPLETE / PAID_CHECKOUT_DISABLED`

Kaan Tufan'ın 2026-08-23 tarihli açık uygulama talimatıyla aşağıdaki geri alınabilir
ürün ve pazar testi yetkilendirildi:

- kalıcı ücretsiz plan yerine kart istemeyen, otomatik yenilenmeyen 30 günlük değerlendirme;
- değerlendirmede 1 aktif vessel/facility, 2 operasyonel kullanıcı, 250 MiB korunan
  depolama ve rolling ayda 25 AI yardımı üst sınırı;
- aktif vessel metrikli Core ve Complete fiyat hipotezlerinin contact-only olarak
  yayımlanması;
- Core için yıllık taahhütte aylık EUR 149 veya aylık EUR 179;
- Complete için yıllık taahhütte aylık EUR 249 veya aylık EUR 299;
- Fleet için fiyat ve limitlerin yazılı kapsamla belirlenmesi;
- ilk 25 nitelikli değerlendirme kaydı veya 2026-10-31 tarihinde, hangisi önceyse,
  kullanım, maliyet ve dönüşüm incelemesi.

Bu kayıt 2/2 gerçek owner `HUMAN_RATIFIED` sonucu değildir. Yayımlanan ücretler
bağlayıcı paid checkout teklifi veya WTP kanıtı sayılmaz; yalnız açıkça etiketlenmiş
ve ödeme bağlantısı üretmeyen fiyat testidir. İkinci gerçek owner'ın finans
ratifikasyonu, mali müşavir onaylı Türkiye vergi/belge rotası, gerçek giderler ve
Paddle sandbox kanıtı tamamlanmadan paid checkout, otomatik ücretli dönüşüm veya
ücretli abonelik aktivasyonu açılamaz.

Bu karar §7'deki free/lifetime, sınırsız support/AI ve süresiz pilot yasağını
değiştirmez. Machine-readable teklif sözleşmesi `shared/commercial/catalog.ts`,
finans ve kanıt defteri ise
`docs/business/2026-08-23-maritime-pricing-paddle-tax-model.md` dosyasıdır.
