# Neryth V8 Evidence and Handoff Contracts

## 1. Amaç ve değişmezler

Bu sözleşme, V8 denizcilik programında araştırma bulgusunun pazarlama iddiasına veya ürün kapsamına dönüşürken izini kaybetmesini engeller. Bütün cycle çıktıları şu kök altında sürümlenir:

`cycleRoot = docs/v8/cycles/<cycleId>`

`cycleId`, G0 geçildiğinde `CYCLE-YYYYMMDD-NN` biçiminde oluşturulur. Bir cycle dosyası sonradan sessizce ezilmez. Revizyon gerekiyorsa yeni cycle açılır veya aynı cycle içinde yeni `revision` kaydı üretilir; önceki dosyanın SHA-256 değeri kayda girer.

Denizcilik giriş dikeyi sabittir. Kanıt, denizcilik içindeki kama ve sırayı değiştirebilir; başka bir dikeye geçiş yalnız açık insan kararıyla mümkündür.

## 2. Ortak kanıt dili

Her karar girdisi aşağıdaki epistemik etiketlerden birini taşır:

| Etiket | Anlamı | Karar kullanımı |
|---|---|---|
| `CONFIRMED` | Güncel, izlenebilir, doğrudan kanıt | Kaynağın kapsamı kadar kullanılabilir |
| `ESTIMATE` | Formülü, aralığı ve varsayımları görünür tahmin | Duyarlılık analiziyle kullanılabilir |
| `INFERENCE` | Bir veya daha fazla kanıttan türetilmiş yorum | Karar gerekçesi olabilir; olgu diye yazılamaz |
| `HYPOTHESIS` | Henüz yanlışlanmamış önerme | Deney veya araştırma gerektirir |
| `UNKNOWN` | Kritik bilgi yok veya doğrulanamıyor | Sıfır, hayır veya evet sayılamaz; kritikse gate'i durdurur |

Kanıt kalitesi ayrıca dört seviyede kaydedilir:

| Seviye | Örnekler |
|---|---|
| `A` | İmzalı ücretli taahhüt, gözlenen fiilî iş akışı, anonimleştirilmiş ürün/operasyon verisi, güncel resmi düzenleyici veya class kaynağı |
| `B` | Birincil görüşme, job shadow, kaybedilen satış analizi, resmi ürün/fiyat/kontrat sayfası, doğrulanmış pilot sonucu |
| `C` | Güvenilir ikincil araştırma, sektör raporu, bağımsız inceleme, topluluk/review madenciliği |
| `D` | Rakip pazarlama metni, arama özeti, genel benchmark, varsayım veya model girdisi |

Kritik pazar, offline, class, fiyat ve güvenlik iddiaları için en az iki bağımsız kaynak gerekir ve bunlardan en az biri `A` veya `B` olmalıdır. Class/flag/regülasyon iddiası ayrıca güncel yetkili birincil kaynağa dayanır. Aynı kurumun birbirini tekrar eden sayfaları bağımsız kaynak sayılmaz.

## 3. Kayıt şemaları

### 3.1 EvidenceRecord

Her kanıt satırı `cycleRoot/evidence/source-ledger.csv` veya `cycleRoot/evidence/interview-ledger.csv` içinde aşağıdaki alanları taşır:

| Alan | Sözleşme |
|---|---|
| `evidenceId` | Değişmez `EVD-<DOMAIN>-NNNN` |
| `hypothesisIds` | İlgili `HYP-###` listesi |
| `evidenceType` | `BEHAVIOR`, `INTERVIEW`, `JOB_SHADOW`, `CONTRACT`, `OFFICIAL`, `PRODUCT`, `DATA`, `SECONDARY`, `MODEL` |
| `sourceType` | Kaynağın somut türü ve sahipliği |
| `sourceRef` | URL, repo yolu veya erişim kontrollü kayıt kimliği; sır içermez |
| `publisherOrRole` | Kurum veya anonim rol; kişisel isim yok |
| `publishedAt` | Varsa kaynak yayın tarihi |
| `observedAt` | Davranışın/görüşmenin gerçekleştiği tarih |
| `retrievedAt` | Kaynağın alındığı tarih ve saat dilimi |
| `geography` | Pazar/coğrafya kapsamı |
| `maritimeSegment` | İlgili vessel/operator segmenti |
| `buyerOrUserRole` | Buyer, daily user veya authority rolü |
| `sampleSize` | Gerçek örneklem; uygulanmıyorsa `N/A` |
| `method` | Nasıl toplandığı ve soru/ölçüm çerçevesi |
| `finding` | Kaynağın desteklediği dar bulgu |
| `counterEvidence` | Çelişen bulgu veya `NONE_FOUND` |
| `limitations` | Bias, kapsam, güncellik ve genellenebilirlik sınırı |
| `epistemicLabel` | Ortak kanıt etiketi |
| `evidenceGrade` | `A`–`D` |
| `freshness` | `CURRENT`, `AGING`, `STALE` ve gerekçe |
| `owner` | Kaydı doğrulayan rol |
| `validUntil` | Yeniden kontrol tarihi |
| `contentHash` | Dosya/kayıt SHA-256 veya erişilebilir eşdeğeri |

Bir satır bilinmeyen değeri boş bırakmaz; `UNKNOWN` yazar. Telifli kaynaklardan uzun alıntı depolanmaz. Görüşme kayıtları anonimleştirilir; isim, e-posta, telefon, gemi IMO numarası ve hassas ham transcript Git'e girmez.

### 3.2 MarketDecision

`cycleRoot/market/05-market-manager-decision.md` en az şunları içerir:

- `decisionId`: `MKT-DEC-NNN`;
- cycle/revision, oluşturma zamanı ve girdi hash manifesti;
- tek primary ICP, bir secondary learning segment ve exclusion list;
- buyer, daily user, forcing event, core job, mevcut alternatif ve switch nedeni;
- segment scorecard ham puanları, ağırlıklı toplamı ve hard-gate sonuçları;
- kabul edilen ve çelişen `evidenceId` listeleri;
- WTP/price hipotezi, erişim kanalı, proof mechanism ve paid-pilot teklifi;
- karara dönüşen `MKT-###` gereksinimleri;
- `GO`, `CONDITIONAL` veya `NO_BUILD_YET` sonucu;
- koşullar, sorumlular, son tarihler ve yeniden açma kriteri;
- Market Manager imzası ve dosya hash'i.

### 3.3 ClaimRecord

Landing ve satışta kullanılabilecek her vaat `CLM-NNNN` kimliğiyle kayıt edilir:

| Durum | Anlamı |
|---|---|
| `VERIFIED_LIVE` | Mevcut ürün/runtime ile kanıtlandı; belirtilen dar kapsamda şimdiki zaman kullanılabilir |
| `PRIVATE_PILOT` | Yalnız adı konmuş pilot kapsamı için mevcut; kamuya genel vaat yapılamaz |
| `PLANNED` | Onaylı planda var fakat teslim edilmedi; şimdiki zaman iddiası yasak |
| `PROHIBITED` | Yanıltıcı, kanıtsız veya stratejik olarak yasak ifade |
| `UNKNOWN` | Durumu doğrulanmadı; yayımlanamaz |

Her ClaimRecord tam metni, TR/EN varyantları, ilgili ICP, `evidenceId`, `MKT-###`, runtime/repo proof yolu, owner, `verifiedAt`, `validUntil`, izinli varyantlar ve yasak yakın anlamlı ifadeleri içerir. `class approved`, `survey accepted`, `works offline`, `predictive AI`, `24/7 support` ve nicel ROI varsayılan olarak `PROHIBITED` kalır; ayrı güncel kanıt olmadan yükseltilemez.

### 3.4 TechnicalRequirement

Her ürün gereksinimi `REQ-NNNN` kimliğiyle şunları taşır:

- kaynak `MKT-###`, `EVD-###` ve varsa `CLM-###`;
- aktör, precondition, olay, beklenen sonuç ve hata davranışı;
- tenant, facility, RBAC, audit, offline ve privacy invariant'ları;
- `P0`, `P1` veya `PARKED` önceliği;
- ölçülebilir acceptance threshold;
- ilgili `RFC-NNN`, gelecekteki `TASK-NNN`, `TEST-NNN` ve `METRIC-NNN`;
- owner, bağımlılık, rollback/kill-switch ve açık non-goal.

P0 gereksinimi pazar kanıtına veya güvenlik/uyumluluk invariant'ına izlenemiyorsa kapsamdan çıkarılır.

### 3.5 DecisionRecord

Kurul kararı `DEC-NNNN` kimliğiyle cycle/revision, girdi hash'leri, bağımsız PREVOTE'lar, Finance verdict'i, POSTVOTE'lar, dissent, conditions, owner, due date, max loss, review date ve varsa insan override'ını taşır. İzinli kararlar:

- `APPROVE`;
- `APPROVE_WITH_CONDITIONS`;
- `RETURN_FOR_REVISION`;
- `DEFER`;
- `REJECT`.

### 3.6 KnownGapRecord

Kullanıcı tarafından bildirilen veya current-product-truth incelemesinde bulunan P0 boşluklar `GAP-V8-NNN` kimliğiyle `cycleRoot/product/00-known-product-gap-dispositions.md` içinde tutulur. Her kayıt en az şunları taşır:

- kullanıcı gözleminin dar, yorumsuz ifadesi ve `USER_OBSERVED` zamanı;
- kaynak program dosyası ve SHA-256;
- `CODE_CONFIRMED`, `RUNTIME_UNREPRODUCED`, `ROOT_CAUSE_UNKNOWN`, `DECISION_REQUIRED`, `SHIP_BLOCKER` durumlarının ayrı boolean/disposition alanları;
- repo proof yolları ve yalnız bu yolların gerçekten desteklediği dar bulgular;
- ilk red-capable test dosyası, komutu, fixture'ı ve beklenen failing assertion;
- sıralı yanlışlanabilir hipotezler, her biri için prediction ve falsifier;
- gerekli insan kararı, dış izin ve erişim sınırı;
- accountable owner, integration owner, reviewer, stop code ve etkilenen gate;
- bağlı `REQ/RFC/TASK/TEST/METRIC` kimlikleri, rollout ve rollback koşulu;
- PII/secret/redaction sınırı ve claim/do-not-say etkisi.

Statik kod bulgusu runtime root cause olarak yeniden etiketlenemez. Bir kullanıcı uyarısı, recovery kopyası veya dar UI filtresi tek başına `SHIP_BLOCKER` disposition'ını kapatamaz.

## 4. İzlenebilirlik zinciri

Programın değişmez zinciri:

`HYP/USER_OBSERVED -> EVD/GAP -> MKT-DEC/MKT -> CLM/REQ -> RFC -> TASK -> TEST -> METRIC`

Zincirin her oku iki yönlü doğrulanır:

- Her downstream kayıt en az bir upstream kimlik taşır.
- Her kabul edilmiş P0 pazar gereksinimi ya uygulanabilir bir zincire bağlanır ya da açıkça `PARKED/REJECTED` gerekçesi alır.
- Bir test geçince claim otomatik olarak `VERIFIED_LIVE` olmaz; runtime scope ve proof owner ayrıca imzalar.
- Bir claim süresi dolduğunda fail-closed davranışla yayından kaldırma görevi oluşur.

## 5. Segment scorecard ve hard gate'ler

Market Manager aşağıdaki önceden ilan edilmiş ağırlıkları kullanır:

| Kriter | Ağırlık |
|---|---:|
| Pain ve urgency | 15 |
| İşin sıklığı ve kritikliği | 10 |
| Buyer–daily user benimseme fizibilitesi | 15 |
| Offline operating fit | 10 |
| Class/regülasyon yolunun açıklığı | 10 |
| WTP ve bütçe kanıtı | 15 |
| Switching/procurement sürtünmesi | 10 |
| Reachability ve kanal | 10 |
| Support/service yükü | 5 |
| **Toplam** | **100** |

Yüksek toplam puan aşağıdaki kırmızıları geçersiz kılamaz:

- P0 iş gerçek bağlantı koşullarında güvenli biçimde tamamlanamıyor;
- satın alma için zorunlu class/operator/vessel kabul yolu bilinmiyor veya fonlanmıyor;
- viable price floor, doğrulanmış WTP tavanını aşıyor;
- buyer satın almak istese bile daily user işi sürdürülebilir eforla tamamlamıyor;
- destek/SLA yükü ekip kapasitesini veya downside ekonomisini aşıyor;
- tenant/facility/RBAC/audit sınırı korunamıyor;
- erişilebilir hesap evreni ve güven kanalı somutlaştırılamıyor.

## 6. Araştırma ve paid-demand eşiği

İlk longlist 4–6 denizcilik alt segmenti içerir. İlk tur hedefi segment başına en az üç buyer ve üç daily-user görüşmesidir. Finalist segmentlerde en az iki job shadow/current-workflow observation, iki switch/churn/no-decision incelemesi ve toplam en az iki class/surveyor/domain-expert doğrulaması yapılır.

Bu sayılar istatistiksel temsil iddiası değildir; karar için asgari çeşitlilik kapısıdır. Beşten az bağımsız sinyalle persona veya mesaj onaylanmaz. Minimum örneklem sağlansa bile saturation ve counter-evidence yoksa sonuç `SAMPLE_INSUFFICIENT` kalır.

Ücretli talep kapısı, birbirinden bağımsız en az üç operatörün en az üç gemiyi kapsayan ücretli pilot, depozito veya fiyatlı ve somut takvimli LOI taahhüdünü gerektirir. En az bir taahhüt Finance'in viable minimum price seviyesinde veya üstünde olmalıdır. Ücretsiz design partner, anket ilgisi, trafik, form doldurma veya sözlü beğeni ücretli kanıt değildir. Harici outreach, reklam veya tahsilat yalnız ayrı insan yetkisiyle yapılır.

## 7. Handoff sözleşmeleri

### Market → Landing

Zorunlu paket:

- signed `MKT-DEC`;
- ICP/buyer/user/trigger/core-job tanımı;
- anonim VOC ve objection bank;
- allowed/conditional/prohibited ClaimRecord girdisi;
- mevcut ürün truth inventory ve proof eksikleri;
- fiyat/CTA hipotezi ve qualification alanları;
- excluded audiences ve do-not-say listesi.

Landing taslakları G2'den sonra başlayabilir; final copy `CLM` durumları teknik truth review'dan geçmeden onaylanamaz.

### Market → Software

Zorunlu paket:

- signed `MKT-DEC` ve `MKT-###` listesi;
- P0 current/future workflow ve ölçülen sürtünmeler;
- offline/connectivity, class, migration, support ve data constraints;
- acceptance metric ve kill criterion;
- açık P1/PARKED/exclusion listesi.

Yazılım ajanı yeni pazar gereksinimi icat etmez. Gerekiyorsa `CHANGE_REQUEST` açar ve Market Manager'a geri döner.

### Known gaps → Software

Zorunlu paket:

- hash-addressed `KnownGapRecord`;
- code-confirmed proof ile runtime/user evidence ayrımı;
- red-capable test ve falsifiable hypothesis listesi;
- domain/UX/security kararı, external permission ve stop code;
- owner/reviewer matrisi ve G4/G5 kabul koşulu.

`GAP-V8-001` ve `GAP-V8-002` market desk research'ünü durdurmaz; fakat ilgili hierarchy/cache ve invitation delivery RFC'leri review edilmeden G4/G5 ilerleyemez.

### Specialist plans → Security/Delivery

Beş specialist plan; girdi hash manifesti, open questions, çelişkiler ve review disposition'larıyla birlikte donar. Security/Delivery yalnız bunların hepsi mevcut ve adversarial review'ları kapanmışsa `product/07-integrated-implementation-plan.md` üretir.

### Market + Landing + Software → Board/Finance

Orkestratör immutable `packet-manifest.json` üretir. Owner proxy'ler yalnız bu frozen packet'i ve governance sözleşmesini okur. Finance yalnız allowlist'teki finans girdilerini okur; owner memo'ları, önerilen nihai fiyat, landing copy ve board klasörü PREVOTE öncesinde allowlist dışıdır.

### Board → Human ratification

Proxy review veya Finance verdict'i insan onayı değildir. Orkestratör PREVOTE, sealed Finance reveal ve POSTVOTE farklarını tek `DEC` kaydında sunar. Material kararlar gerçek iki sahibin 2/2 onayını almadan `IMPLEMENTATION_AUTHORIZED` olamaz.

## 8. Handoff reddetme kodları

Bir ajan eksik paketi yorumlayarak doldurmaz; aşağıdaki kodlardan biriyle geri verir:

- `EVIDENCE_INCOMPLETE`;
- `SAMPLE_INSUFFICIENT`;
- `G2_BLOCKED`;
- `COPY_BLOCKED`;
- `PROOF_GAP`;
- `OFFLINE_ARCH_BLOCKED`;
- `CLASS_PATH_HOLD`;
- `ASSET_HIERARCHY_SCOPE_UNRESOLVED`;
- `EMAIL_DELIVERABILITY_EVIDENCE_INCOMPLETE`;
- `TECH_PLAN_BLOCKED`;
- `FINANCE_INPUT_INCOMPLETE`;
- `HUMAN_RATIFICATION_REQUIRED`.

Her ret; eksik kayıtları, sahibi, gerekli kanıtı ve yeniden değerlendirme koşulunu açıklar.
