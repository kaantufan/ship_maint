# Neryth V8 Maritime Charter

## 1. Değişmez karar

Neryth V8'in pazara giriş dikeyi **denizciliktir**.

Bu karar araştırma konusu değildir. Araştırma ve kurul:

- denizcilik içindeki ilk alt segmenti;
- ilk satın alma tetikleyicisini;
- ilk çekirdek işi;
- teklif, fiyat, satış kanalı ve uygulama sırasını

kanıtla değiştirebilir. Başka bir sektöre giriş önermek, bu charter açık bir insan kararıyla değiştirilmedikçe kapsam dışıdır.

Bir denizcilik alt segmentinin reddedilmesi, denizcilikten çıkmak anlamına gelmez. Sonuç `PIVOT_WITHIN_MARITIME` veya `NO_BUILD_YET` olabilir.

## 2. V8'in sorusu

V8'in ana sorusu “hangi modülleri ekleyelim?” değildir:

> Hangi denizcilik müşterisi, hangi gerçek olayda, hangi tek kritik işi için mevcut yöntemini bırakacak kadar acı, bütçe ve geçiş motivasyonuna sahiptir; gemideki kullanıcı bu işi neden Neryth'te tamamlar?

Nihai kama şu dört parçayı tek cümlede cevaplamalıdır:

`[tek ICP] + [tek forcing event] + [tek core job] + [kanıtlı switch nedeni]`

## 3. Test edilecek başlangıç hipotezleri

Claude metni ve mevcut sistem incelemesi karar değil, aşağıdaki hipotez kayıtlarının başlangıcıdır:

| ID | Hipotez | Yanlışlayıcı kanıt örneği |
|---|---|---|
| HYP-001 | Manuel veri girişi benimsenmenin merkezî riskidir. | Temsilî kullanıcılar mevcut yönteme eşit veya daha az eforla düzenli kayıt yapar. |
| HYP-002 | Alıcı ile gemideki kullanıcının teşvikleri ayrışır. | Aynı değer önerisi iki rol için de geçmiş davranışla doğrulanır. |
| HYP-003 | Gerçek offline write/sync ilk maritime offer için P0'dır. | Seçilen segment ve çekirdek iş kesintisiz bağlantıda yürür ve bunu saha kanıtı doğrular. |
| HYP-004 | Bazı segmentlerde class/PMS acceptance satın alma kapısıdır. | Seçilen offer class survey credit gerektirmeden bağımsız system of record olarak satın alınır. |
| HYP-005 | Class tracking desteği, class approval değildir. | Güncel otorite Neryth'in mevcut kapsamını açıkça onaylı scheme olarak kabul eder. |
| HYP-006 | “AI predictive maintenance” mevcut veri ve algoritma doğruluğunun önündedir. | Tekrarlanabilir backtest, kalibrasyon, yeterli veri ve ölçülmüş müşteri sonucu elde edilir. |
| HYP-007 | Manual/RAG yardımı değer üretir fakat tek başına moat değildir. | Müşteri bunu satın alma ve kalma nedeni olarak davranışla kanıtlar. |
| HYP-008 | 11 sektörlü pazarlama ilk maritime satışını sulandırır. | Maritime alıcıları geniş platform anlatısında daha yüksek anlayış ve nitelikli talep gösterir. |
| HYP-009 | Küçük filo ile ödeme isteği arasında stratejik kıskaç vardır. | Erişilebilir küçük/orta operatörler viable price corridor içinde ücretli pilot imzalar. |
| HYP-010 | Gulet/yat sezonluğu yıllık SaaS ekonomisini zayıflatabilir. | Yıl boyu bakım/sertifika değeri ve yıllık ödeme davranışı doğrulanır. |
| HYP-011 | İki kişilik ekip enterprise 7/24 SLA'yı mevcut fiyatla sürdüremez. | Kaynaklı kapasite ve maliyet modeli pozitif contribution ile SLA'yı karşılar. |
| HYP-012 | Domain bilgisi tek kişiye bağlıysa key-person riski oluşur. | Bilgi, ilişkiler, IP ve süreçler çoklu ve sözleşmeli biçimde kurumsallaşmıştır. |

## 4. Kanıt dili

Her önemli ifade aşağıdaki etiketlerden birini taşır:

- `CONFIRMED`: güncel ve izlenebilir birincil/fiilî kanıt;
- `ESTIMATE`: formülü ve aralığı görünen tahmin;
- `INFERENCE`: kanıtlardan türetilen, açıkça yorum olarak yazılan sonuç;
- `HYPOTHESIS`: henüz test edilmemiş önerme;
- `UNKNOWN`: karar için gereken fakat bulunmamış bilgi.

`UNKNOWN` sıfır, hayır veya evet değildir. Kritik bir `UNKNOWN`, downstream kapıyı bloklar.

## 5. Planlama sınırı

`.v8/state.json` içindeki `implementationAuthorized` değeri `false` olduğu sürece:

- ürün, landing, schema, migration, test veya altyapı implementasyonu yapılmaz;
- ücretli reklam, outreach, teklif isteme, form doldurma veya harici mesaj gönderilmez;
- prod, SSH, deploy, secret veya müşteri verisine yazılmaz;
- mevcut V7.6 çalışma dosyaları stage/commit/discard/rename edilmez.

Bu dönemde yalnız `docs/v8/**`, master plan, repo-local agent/skill tanımları ve `.v8/state.json` değişebilir.

## 6. Başarı tanımı

Planlama ancak şu sonuçlarla tamamlanır:

1. Kanıtla seçilmiş tek maritime ICP ve wedge;
2. buyer, daily user, trigger, current alternative ve paid pilot teklifi;
3. approved/conditional/prohibited claim ledger;
4. altı teknik plan ve traceable birleşik implementation plan;
5. üç landing planı ve exact-file implementation planı;
6. kaynaklı finans modeli, viable price corridor ve downside görünümü;
7. iki bağımsız owner review, blinded finance review ve insan 2/2 ratifikasyonu;
8. implementasyon hâlâ kapalıyken `G7_PLAN_APPROVED` durumu.
