# Neryth · Fiyatlandırma ve Finansal Model

Tarih: 31 Temmuz 2026 · Kur: 1 USD = 47,4 TL (30 Temmuz 2026)
Kapsam: fiyatlandırma metriği, altı paket, gelir gider tablosu, kullanıcı artışı,
kurucu müşteri programı. **Siteye hiçbir değişiklik yapılmadı.**

---

## 0. Modelin dayandığı veriler ve varsayımlar

**Dışarıdan doğrulanan (araştırma):**

| Veri | Değer | Kaynak |
|---|---|---|
| MaintainX Essential / Premium | 21 / 59 USD kullanıcı/ay | Facilio, Fabrico fiyat rehberleri |
| UpKeep Lite / Starter / Pro | 20 / 45 / 75 USD kullanıcı/ay | ITQlick, Facilio karşılaştırmaları |
| Limble Standard | 28 USD kullanıcı/ay | ITQlick, SelectHub |
| Fiix Basic / Professional | 45 / 75 USD kullanıcı/ay | Facilio karşılaştırması |
| Türkiye KOBİ CMMS beklentisi | 50 to 500 USD/ay | yerel sağlayıcı rehberleri |
| gpt-4o-mini | 0,15 USD / 1M girdi, 0,60 USD / 1M çıktı | OpenAI fiyat sayfası |
| text-embedding-3-small | 0,02 USD / 1M token | OpenAI fiyat sayfası |
| Türk sahipli filo | ~2.150 gemi (Haz 2025) | sektör basını |
| USD/TRY | 47,4 | piyasa verisi, 30 Tem 2026 |

**Benim koyduğum varsayımlar (siz düzeltmelisiniz):**

| Varsayım | Değer | Not |
|---|---|---|
| Sunucu ve yedek | 5.100 TL/ay | mevcut kiralık sunucu; gerçek faturanızla değiştirin |
| Diğer sabit gider | 11.400 TL/ay | mali müşavir, araçlar, alan adı, izleme |
| Kurucu maliyeti | 120.000 TL/ay (2 kişi) | ayrı senaryo olarak gösterildi |
| Destek yükü | 1,5 saat/müşteri/ay | ilk yıl için; saatlik iç maliyet 900 TL |
| Aylık kayıp (churn) | %2,5 | yıllık sözleşmede daha düşük olur |
| Müşteri kazanma (CAC) | 14.000 TL | kurucu zamanı + yol; reklam bütçesi yok |

Bu üç kalem (sunucu, kurucu maliyeti, destek yükü) sonucun tamamını belirliyor.
Gerçek rakamları verirseniz modeli aynı gün yeniden çalıştırırım.

---

## 1. Fiyatlandırma metriği kararı

**Öneri: tesis + koltuk (hibrit), talep açan kullanıcı ücretsiz.**

Gerekçe, üç ayrı şapkadan:

- **Mühendis:** Sistem tesis düzeyinde kurgulanmış. Sektör bağlamı, özellik
  kapıları ve veri ayrımı tesis üzerinden işliyor. Faturayı da aynı eksende
  kesmek, kod ile ticaretin aynı yeri göstermesi demek. Kullanıcı sayısını tek
  metrik yaparsanız, mimarinizin en güçlü tarafını satamazsınız.
- **İşletmeci:** Saf kullanıcı başı fiyat, müşteriyi teknisyen eklemekten
  caydırır. Bakım yazılımında en büyük başarısızlık nedeni budur: sahaya
  yayılmaz, ofiste kalır, sonra da "kullanılmıyor" diye bırakılır.
- **Pazarlamacı:** Rakiplerin tamamı kullanıcı başı. "Tesis başı sabit paket,
  içinde koltuklar dahil" cümlesi karşılaştırmayı sizin lehinize kırar; müşteri
  10 kullanıcıda 9.954 TL yerine 5.900 TL görür.

Talep açan kullanıcılar (üretim operatörü, vardiya amiri) sınırsız ve ücretsiz.
Maliyeti neredeyse sıfır, yayılmayı hızlandırır, pazar standardıdır.

---

## 2. Paket tablosu

Fiyatlar TL/ay, **yıllık peşin** ödemeye göredir. Aylık ödemede %20 fark uygulanır.

| Paket | TL/ay | USD | Tesis | Koltuk | Koltuk başı TL | Aylık ödemede |
|---|---:|---:|---:|---:|---:|---:|
| **Starter** | 2.900 | 61 | 1 | 5 | 580 | 3.480 |
| **Smart** | 5.900 | 124 | 1 | 10 | 590 | 7.080 |
| **Plus** | 11.900 | 251 | 2 | 20 | 595 | 14.280 |
| **Pro** | 23.900 | 504 | 4 | 40 | 598 | 28.680 |
| **Max** | 44.900 | 947 | 8 | 80 | 561 | 53.880 |
| **Ultra** | 79.900 | 1.686 | 16 | 160 | 499 | 95.880 |

Koltuk başı fiyat bilinçli olarak yatay: müşteri büyüdükçe indirim hissi
Max ve Ultra'da devreye giriyor. Fiyat merdiveni her adımda kabaca iki katı,
bu da "bir üst pakete geçme" kararını kolay veriyor.

### Paket içerikleri

| Yetenek | Starter | Smart | Plus | Pro | Max | Ultra |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| İş emri, arıza kaydı | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Periyodik bakım planı | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Kontrol listeleri | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Mobil saha kullanımı | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Talep açan kullanıcı | sınırsız | sınırsız | sınırsız | sınırsız | sınırsız | sınırsız |
| Çalışma saati ve ölçüm girişi | — | ✔ | ✔ | ✔ | ✔ | ✔ |
| Yedek parça ve malzeme listesi | — | ✔ | ✔ | ✔ | ✔ | ✔ |
| Standart raporlar | — | ✔ | ✔ | ✔ | ✔ | ✔ |
| Çoklu tesis | — | — | ✔ | ✔ | ✔ | ✔ |
| Rol bazlı yetki (6 rol) | temel | temel | ✔ | ✔ | ✔ | ✔ |
| SLA ve öncelik kuralları | — | — | ✔ | ✔ | ✔ | ✔ |
| Sertifika ve denetim izleri | — | — | ✔ | ✔ | ✔ | ✔ |
| Sektör presetleri (tesis bazlı) | 1 | 1 | 2 | tümü | tümü | tümü |
| Yapay zekâ yardımcı | — | — | — | ✔ | ✔ | ✔ |
| Dışa aktarım ve entegrasyon arayüzü | — | — | — | ✔ | ✔ | ✔ |
| Gelişmiş raporlama | — | — | — | — | ✔ | ✔ |
| Öncelikli destek | — | — | e-posta | e-posta | telefon | telefon + özel |
| Kurulum ve eğitim | — | — | — | 1 gün | 2 gün | dahil |
| Ayrılmış kurulum seçeneği | — | — | — | — | — | ✔ |

> **Uyarı (mühendis şapkası):** Yapay zekâ yardımcı ve gelişmiş raporlama
> satır satır doğrulanmadan Pro ve üstünde satılmamalı. Bir özelliği pakete
> koymak, onu taahhüt etmek demektir. Doğrulanana kadar bu iki satırı
> "yol haritasında" olarak sunun, fiyata dahil etmeyin.

### Ek hizmetler

| Kalem | Fiyat |
|---|---:|
| Ek tesis | 3.900 TL/ay |
| Ek 10 koltuk | 2.400 TL/ay |
| Veri taşıma (mevcut kayıtların aktarımı) | 18.000 TL tek seferlik |
| Yerinde kurulum ve eğitim (gün) | 12.000 TL |
| Özel entegrasyon (ERP, muhasebe) | 45.000 TL'den başlayan proje |
| Genişletilmiş destek (4 saat yanıt) | aylık bedelin %15'i |

---

## 3. Rakip karşılaştırması (10 kullanıcı, TL/ay)

| Ürün | TL/ay |
|---|---:|
| **Neryth Smart** | **5.900** |
| MaintainX Essential | 9.954 |
| Limble Standard | 13.272 |
| UpKeep Starter | 21.330 |
| MaintainX Premium | 27.966 |
| Fiix Professional | 35.550 |

Konum: **aynı işi gören en ucuz ciddi seçenekten yaklaşık %40 aşağıda**, üstelik
TL faturalı, Türkçe ve yerinde destekli. Bu üçü birlikte, kur riskini kendi
üstüne alan bir KOBİ için tek başına fiyattan daha güçlü bir argüman.

Dikkat: ucuzluk kalıcı bir konum değildir. Referanslar oturduktan sonra
fiyatı %20 to %30 yukarı çekmeyi 12. aya planlayın; kurucu müşterilerin
fiyatı sözleşmeyle kilitli kalsın.

---

## 4. Denizcilik (armatör) fiyatlandırması

Gemi bir tesistir; metrik doğal olarak **gemi başı**dır. Uluslararası PMS
yazılımları gemi başı fiyatlıyor ve bant 150 to 600 USD/gemi/ay civarında.

| Segment | TL/gemi/ay | USD | 10 gemilik filo (%15 indirimli) |
|---|---:|---:|---:|
| Koster / küçük tonaj | 8.900 | 188 | 75.650 TL/ay |
| Orta tonaj | 14.900 | 314 | 126.650 TL/ay |
| Büyük tonaj / tanker | 22.900 | 483 | 194.650 TL/ay |

Ofis (teknik müdür, satın alma, süperintendent) koltukları dahildir; gemi
başı fiyat bunu zaten kapsar. Türk sahipli filo ~2.150 gemi; %1'lik pay
(21 gemi) koster fiyatıyla bile aylık ~187.000 TL demektir.

---

## 5. Maliyet yapısı

**Değişken (hesap başına, ay):**

| Kalem | TL |
|---|---:|
| Sunucu ve veritabanı payı | 260 |
| Yapay zekâ kullanımı (gpt-4o-mini + gömme) | 60 |
| Destek (1,5 saat × 900 TL) | 1.350 |
| **Toplam** | **1.670** |
| Tahsilat komisyonu | ciro üzerinden %2,9 |

Yapay zekâ maliyeti şaşırtıcı derecede düşük: günde 40 soru, soru başına
~3.000 girdi ve 500 çıktı token varsayımıyla aylık maliyet 1 USD'nin altında.
Yani yapay zekâ, fiyatı yukarı çeken bir özellik olarak satılabilir ama
maliyet tarafında bir yük değil. Asıl değişken maliyet **destek saatidir**.

**Sabit (ay):** 16.500 TL (sunucu 5.100, mali müşavir 6.000, araçlar 2.500,
izleme 500, alan adı 400, diğer 2.000). Kurucu maliyeti hariç.

**Brüt marj: %80.** SaaS için sağlıklı; destek yükü 1,5 saatin altına inerse %85'e çıkar.

---

## 6. Gelir gider tablosu (24 ay, temel senaryo)

Paket dağılımı varsayımı: Starter %35, Smart %32, Plus %20, Pro %9, Max %3, Ultra %1
→ **hesap başı ortalama gelir (ARPA) 9.580 TL/ay**, ortalama 12,8 koltuk.

| Ay | Yeni | Hesap | Kullanıcı | MRR (TL) | Değişken | Sabit | Satış | EBITDA | Kümülatif |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 3 | 2 | 4 | 51 | 19.502 | 7.212 | 16.500 | 28.000 | -32.210 | -87.034 |
| 6 | 4 | 14 | 176 | 85.599 | 25.482 | 16.500 | 56.000 | -12.383 | -164.507 |
| 9 | 5 | 26 | 331 | 201.803 | 49.108 | 16.500 | 70.000 | 66.194 | -36.699 |
| 12 | 6 | 40 | 511 | 337.533 | 76.705 | 16.500 | 84.000 | 160.328 | 358.216 |
| 15 | 7 | 56 | 716 | 491.364 | 107.982 | 16.500 | 98.000 | 268.882 | 1.064.615 |
| 18 | 8 | 74 | 943 | 661.971 | 142.671 | 16.500 | 112.000 | 390.801 | 2.123.632 |
| 21 | 9 | 93 | 1.191 | 848.128 | 180.520 | 16.500 | 126.000 | 525.108 | 3.573.390 |
| 24 | 10 | 114 | 1.459 | 1.048.696 | 221.300 | 16.500 | 140.000 | 670.896 | 5.449.226 |

- **Aylık başabaş: 7. ay. Kümülatif başabaş: 10. ay.**
- 24. ay: 114 hesap, ~1.459 kullanıcı, **ARR 12,58 milyon TL (265.000 USD)**.
- En derin nakit çukuru: 6. ay civarı, yaklaşık **-165.000 TL**. İhtiyacınız olan
  sermaye budur; 250.000 TL tampon rahat ettirir.

### Kurucu maaşı dahil (2 kişi × 60.000 TL)

| Ay | MRR | Sabit | EBITDA | Kümülatif |
|---:|---:|---:|---:|---:|
| 6 | 85.599 | 136.500 | -132.383 | -884.507 |
| 12 | 337.533 | 136.500 | 40.328 | -1.081.784 |
| 18 | 661.971 | 136.500 | 270.801 | -36.368 |
| 24 | 1.048.696 | 136.500 | 550.896 | 2.569.226 |

Kurucular kendine maaş yazdığında: **aylık başabaş 11. ay, kümülatif başabaş
18. ay, gereken sermaye ~1,1 milyon TL.** Bu, işin gerçek finansman ihtiyacıdır;
ilk tablodaki 165.000 TL "maaş almayan iki kurucu" senaryosudur.

---

## 7. Üç senaryo

| Senaryo | Ayda yeni müşteri | 24. ay hesap | 24. ay kullanıcı | 24. ay MRR | ARR (USD) | Aylık başabaş |
|---|---|---:|---:|---:|---:|---:|
| Temkinli | 1 to 5 | 65 | 828 | 575.346 TL | 145.657 | 9. ay |
| **Temel** | 2 to 10 | 114 | 1.459 | 1.048.696 TL | 265.493 | 7. ay |
| İyimser | 1 to 18 | 198 | 2.522 | 1.846.833 TL | 467.553 | 6. ay |

Gerçekçilik notu: temel senaryo ortalama **ayda 5 kapanmış satış** demek. İki
kurucunun yarı zamanlı satışıyla bu üst sınırdır. Temkinli senaryoyu bütçe,
temel senaryoyu hedef olarak alın. İyimser senaryo ancak bir bayi ya da
sektör derneği anlaşmasıyla gerçekleşir.

---

## 8. Birim ekonomi

| Ölçü | Değer |
|---|---:|
| ARPA | 9.580 TL/ay |
| Brüt marj | %80 |
| Aylık kayıp | %2,5 → ortalama ömür 40 ay |
| LTV | 305.287 TL |
| CAC | 14.000 TL |
| LTV / CAC | 21,8 |
| CAC geri ödeme | 1,8 ay |

**Bu orana güvenmeyin.** LTV/CAC 21,8 çıkıyor çünkü CAC'ta reklam yok ve kurucu
zamanı 900 TL/saat gibi düşük fiyatlanmış. Ücretli kanal açtığınızda CAC
40.000 to 80.000 TL'ye çıkar ve oran 4 to 7 bandına iner; sağlıklı aralık da
zaten odur. Bugünkü rakam sadece şunu söylüyor: **kurucu satışıyla büyürken
her müşteri 2 ay içinde kendini ödüyor.**

Duyarlılık: paket dağılımı değişirse ARPA de değişir.

| Dağılım | ARPA | 100 hesapta MRR |
|---|---:|---:|
| KOBİ ağırlıklı (Starter + Smart %80) | 7.690 TL | 769.000 TL |
| Temel varsayım | 9.580 TL | 958.000 TL |
| Orta ölçek ağırlıklı | 13.680 TL | 1.368.000 TL |

---

## 9. Kurucu müşteri programı (isim duyurma fiyatı)

Hedef: küçük ölçekli fabrikatörler ve koster armatörleri. İlk **10 müşteri**.

**Teklif: tam erişim, 4.900 TL/ay ya da 49.000 TL yıllık peşin (2 ay bedelsiz).
Fiyat 24 ay kilitli.**

Neden bu rakam:

- Değişken maliyet 1.670 TL; müşteri başı katkı **3.230 TL/ay**. Yani zarar
  ettiren bir fiyat değil, marjı düşük ama pozitif.
- **5,1 kurucu müşteri sabit giderin tamamını karşılıyor.** Onuncu müşteride
  şirket, kurucu maaşı hariç, kendi ayakları üzerinde duruyor.
- Rakip karşılaştırmasında 4.900 TL, MaintainX'in 5 kullanıcılık girişine denk.
  Yani müşteri, "beş kullanıcılık yabancı paket parasına sınırsız yerli sistem"
  cümlesini duyuyor. Satışta işe yarayan cümle budur.
- 10 müşteri: aylık 49.000 TL MRR, yıllık peşinlerde **490.000 TL nakit**.
  Bu nakit, ilk yılın nakit çukurunu tek başına kapatır.

**Karşılığında ne isteyin (bedava vermeyin):**

1. İsim ve logo kullanım hakkı, iki cümlelik referans.
2. Üç ayda bir 45 dakikalık ürün görüşmesi (yol haritası girdisi).
3. Sonuç ölçümü: devreye alma öncesi ve altı ay sonrası için açık iş sayısı,
   gecikme oranı gibi kendi verileri (vaka çalışması için).
4. En az bir sektör dernek etkinliğinde referans konuşması ya da saha ziyareti.

**Sınırlar:** 10 hesapla kapatın ve tarihi ilan edin ("31 Aralık 2026'ya kadar").
Kıtlık olmadan bu fiyat, ileride tam fiyata geçişinizi zorlaştırır. Kilitli
fiyat sözleşmede "mevcut kapsam için" diye yazılsın; yeni modüller fiyata dahil
olmasın.

**Ücretsiz pilot:** 60 gün, tek tesis, en fazla 10 koltuk, veri taşıma hariç.
Pilotu ücretsiz verin ama **kurulum gününü faturalayın** (12.000 TL). Parasını
ödeyen pilot, projeye sahip çıkar; bedava pilot rafta kalır.

---

## 10. İlk 90 gün için ne yapılmalı

1. **Fiyatı siteye koymayın.** Şu an "görüşmeye göre" doğru karar. Kurucu
   müşteri programını tek sayfalık PDF olarak taşıyın.
2. **İki dikey seçin:** küçük plastik/metal işleme fabrikaları (İkitelli, Bursa,
   Konya) ve koster armatörleri (Tuzla, İMEAK DTO çevresi). Aynı anda üç sektör
   kovalamak, bu ekip büyüklüğünde satışı öldürür.
3. **Referans üretimi satıştan önce gelsin.** İlk üç müşteride hedef gelir değil,
   ölçülebilir sonuçtur.
4. **Destek saatini ölçün.** Model 1,5 saat/müşteri varsayıyor; gerçek 4 saat
   çıkarsa brüt marj %80'den %60'a düşer ve tüm tablo değişir. İlk günden
   destek süresini kaydedin.
5. **Kur riskini fiyata yazın.** OpenAI ve sunucu giderleri dolar; gelir TL.
   Sözleşmeye yıllık kur ayarlaması maddesi koyun (TÜFE veya kur, hangisi
   yüksekse).

---

## 11. Neyi bilmiyorum

Bu modelin üç zayıf noktası var, dürüst olmak gerekirse:

- **Gerçek sunucu ve altyapı faturanız.** 5.100 TL varsaydım.
- **Destek yükü.** Hiç müşteri deneyimi olmadan konulan en riskli varsayım.
- **Satış hızı.** Ayda 5 kapanış, ürünü kimin sattığına bağlı. Kurucular kod
  yazarken bu rakam düşer.

Bu üçünü verin, modeli aynı gün gerçek rakamlarla yeniden çalıştırırım.
