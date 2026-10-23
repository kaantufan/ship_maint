# Neryth_Telemetry_Master_Plan

> **Sürüm:** 1.1 · **Tarih:** 10 Ağustos 2026 · **Sahip:** Kaan
> **v1.1 değişikliği:** Erişim Merdiveni (Bölüm 3.4), B0 fazı (Erişim Katmanı Danışmanlığı), İlke 6 + KC-9/KC-10, `MachineAccessAssessment` tablosu, R-51…R-54 — "haberleşme modülü kaçınılmaz mı?" sorusunun ürün cevabı
> **Durum:** PLAN — henüz kod yazılmadı, branch açılmadı
> **Hedef sürüm:** Neryth V8.0 "Telemetry"
> **Önceki doküman:** `docs/plans/NERYTH_TELEMETRY_MASTER_PLAN_V8.html` (araştırma raporu — bu plan onun uygulanabilir hâlidir)

---

## 0. Doküman Kimliği ve Kullanım

### 0.1 Bu doküman nedir

Neryth'e gerçek zamanlı makine verisi kazandırma işinin **uygulanabilir, faz faz, adım adım** planı. Araştırma raporu "ne yapılmalı"yı anlatıyordu; bu doküman "nasıl, hangi sırayla, hangi testle, hangi kabul kriteriyle" sorusunu cevaplar.

### 0.2 İki ana ayrım

| Track | Kapsam | Öncelik |
|---|---|---|
| **TRACK A — DONANIMSIZ** | Müşteri **hiçbir yeni donanım satın almadan** kullanabildiği her şey | **ÖNCE. Tamamı bitmeden Track B'ye geçilmez.** |
| **TRACK B — DONANIMLI** | Yeni fiziksel sensör / gateway satın alınmasını gerektiren her şey | Track A tamamlandıktan sonra |

**Sınır tanımı (kesin):** Yazılım müşterinin **mevcut** bilgisayarında/sunucusunda çalışıyorsa → **Track A**. Müşterinin **yeni bir kutu veya sensör satın alması** gerekiyorsa → **Track B**. Bu ayrım tartışmaya kapalıdır; bir faz hangi track'te olduğunu bu tek soruyla belirler.

### 0.3 Faz numaralandırma

- `F#` — Ortak temel fazları (her iki track de bunlara bağımlı)
- `A#` — Track A (donanımsız) fazları
- `B#` — Track B (donanımlı) fazları
- `A#.#` — Faz içi adımlar
- `T-A#-##` — Test modülü kimliği
- `R-##` — Araştırma notu (ajan gönderilecek konu)

### 0.4 Her fazın standart yapısı

Her faz aşağıdaki bölümleri **eksiksiz** içerir. Bir bölüm boşsa "Yok" yazılır, atlanmaz.

1. **Amaç** — bir cümlede ne başarılıyor
2. **Ön koşul** — hangi fazlar bitmiş olmalı
3. **Donanım gereksinimi** — Yok / Var (varsa ne)
4. **Süre tahmini**
5. **Sorumlu ajan** — V7.2 ajan hiyerarşisinden
6. **Adımlar** — numaralı, detaylı
7. **Veritabanı değişiklikleri** — migration adı + çakışma kontrolü
8. **Test modülleri** — tablo hâlinde, başarı kriteriyle
9. **Doğruluk kontrolü** — %99.5 hedefine bu fazın katkısı ve ölçümü
10. **Araştırma notları** — ajan gönderilecek açık sorular
11. **Kabul kriterleri (DoD)** — madde madde, ölçülebilir
12. **Riskler**

---

## 1. Yönetici Özeti

### 1.1 Ne yapıyoruz

Neryth bugün tüm fiziksel ölçümleri **elle** alıyor. Bu plan, o veriyi otomatikleştirir — **önce hiç donanım satın almadan**, sonra gerekiyorsa sensörle.

### 1.2 Altı taşıyıcı ilke

| # | İlke | Neden |
|---|---|---|
| 1 | **Donanımsız yol önce, tamamı bitene kadar donanıma geçilmez** | En hızlı değer, en düşük satış sürtünmesi, en geniş müşteri kitlesi |
| 2 | **Mevcut veritabanı şeması bozulmaz — sadece eklenir** | 3053 satırlık, üretimde çalışan şema. Kırıcı değişiklik = veri kaybı riski |
| 3 | **Müşteri hiçbir şey yapılandırmaz** | Modbus register'ı, IP, sertifika, firewall kuralı girmez. Keşfet → öner → onaylat |
| 4 | **%99.5 okuma doğruluğu ölçülebilir bir SLO'dur, temenni değil** | Ölçüm sistemi (DAS) fazlardan biri, sonradan eklenen bir kontrol değil |
| 5 | **Satın alınmayan modül görünmez** | Kullanıcı bazlı modül yetkilendirme; kapalı modülün API'si 403, UI'da yok |
| 6 | **Neryth donanım satmaz ve kurmaz — tespit eder, söyler, yönlendirir** | Haberleşme modülü/gateway tedariki, stok, garanti, RMA, elektrik montaj sorumluluğu CMMS SaaS'ın işi değil. Marjı yer, riski büyütür. Bkz. Bölüm 3.4 |

### 1.3 Faz haritası (özet)

```
ORTAK TEMEL
  F1  Şema çakışma analizi ve dondurma            2 gün
  F2  Sıfır-çakışma veritabanı tasarımı           1 hafta
  F3  Güvenlik & izolasyon modeli                 1 hafta
  F4  Modül yetkilendirme sistemi                 4 gün
  F5  Doğruluk Güvence Sistemi (DAS) iskeleti     1 hafta
                                                  ─────────
                                                  ~3.5 hafta

TRACK A — DONANIMSIZ  (öncelik)
  A1  Türetilmiş Zeka (sıfır entegrasyon)         2 hafta
  A2  Görüntü/OCR ile gösterge okuma              2 hafta
  A3  Ingest Sözleşmesi (REST + MQTT)             2.5 hafta
  A4  Yazılım Connector (mevcut ağdaki cihazlar)  4 hafta
  A5  OEM Telematik API (AEMP/ISO 15143-3)        1.5 hafta
  A6  Maritime yazılım yolu (Signal K / AMS)      2.5 hafta
  A7  Devreye Alma Deneyimi + Otomatik Keşif      3 hafta
  A8  Telemetri Dashboard sayfası + UI/UX         2.5 hafta
                                                  ─────────
                                                  ~20 hafta

TRACK B — DONANIMLI
  B0  Erişim Katmanı Danışmanlığı (donanım satmadan) 2 hafta
  B1  Neryth Edge Agent (paketli cihaz)           4 hafta
  B2  Akım kelepçesi / çalışma saati otomasyonu   2 hafta
  B3  Titreşim & sıcaklık sensör entegrasyonu     3 hafta
  B4  Maritime sertifikalı gateway                3 hafta
  B5  Kestirimci katman (ISO 13374)               4 hafta
                                                  ─────────
                                                  ~18 hafta
```

**Toplam:** ~42 hafta (paralel çalışma ile kısalabilir). **İlk satılabilir çıktı:** F fazları + A1 + A3 sonunda (~9 hafta).

---

## 2. Temel İlkeler ve Kırmızı Çizgiler

### 2.1 Kırmızı çizgiler — ihlali ship-blocker

| # | Kural | Doğrulama |
|---|---|---|
| KC-1 | Mevcut hiçbir tabloda **kolon silinmez, tip değiştirilmez, kısıt daraltılmaz** | `prisma migrate diff` çıktısı incelenir; `DROP`/`ALTER TYPE`/`ADD CONSTRAINT` içeren migration reddedilir |
| KC-2 | Her yeni tabloda `companyId` **zorunlu**, `facilityId` **zorunlu ve composite FK** `[facilityId, companyId]` | Şema lint testi `T-F2-03` |
| KC-3 | Telemetri verisine erişen hiçbir sorgu `req.tenantPrisma` dışından geçmez; raw SQL yolu tek bir repository sınıfına hapsedilir | Kod taraması testi `T-F3-01` |
| KC-4 | Her telemetri tablosunda **Postgres Row Level Security** açık | `T-F3-02` |
| KC-5 | AI tag eşleme önerisi **asla otomatik bağlanmaz** — insan onayı zorunlu | `T-A7-06` |
| KC-6 | `baselineCompletedAt` null iken **alarm üretilmez** | `T-A8-04` |
| KC-7 | Yeni protokol yolları **salt-okunur**; yazma fonksiyonları derlemeye dahil edilmez | `T-B1-05` build-time assertion |
| KC-8 | Satın alınmamış modülün endpoint'i **403**, UI'da render edilmez | `T-F4-02` |
| KC-9 | Erişim Merdiveni Basamak 6 (PLC haberleşme kartı) önerilmeden önce **Basamak 5 alternatifi sorulur ve cevabı kaydedilir** | `T-B0-04` |
| KC-10 | Neryth donanım **satmaz, stoklamaz, kurmaz** — BOM üretir ve partnere yönlendirir | Ticari kural; `T-B0-06` UI'da satın alma akışı olmadığını doğrular |

### 2.2 Karmaşıklık bütçesi

- Yeni tablo sayısı: **en fazla 14** (v1.0'da 12 idi; F3.4 `TelemetrySecret` ile 13, Bölüm 3.4.4 `MachineAccessAssessment` ile 14 oldu — her ikisinin gerekçesi ilgili bölümde). Aşılırsa tasarım gözden geçirilir.
- Yeni enum sayısı: **en fazla 9**.
- Mevcut enum'a değer ekleme: serbest (Postgres `ALTER TYPE ... ADD VALUE` kırıcı değildir).
- Yeni servis dosyası: `backend/src/services/telemetry/` altında toplanır, başka klasöre dağılmaz.

---

## 3. Kapsam Ayrımı

### 3.1 Track A — Donanımsız: ne kapsıyor

| Yol | Veri kaynağı | Müşteri ne yapar |
|---|---|---|
| **A1 Türetilmiş** | Neryth'in kendi verisi (iş emri, bakım kaydı, arıza geçmişi) | Hiçbir şey — açılır açılmaz çalışır |
| **A2 Görüntü/OCR** | Teknisyenin telefonu, analog/dijital gösterge fotoğrafı | Fotoğraf çeker |
| **A3 Ingest Push** | Müşterinin mevcut SCADA/Ignition/historian'ı | API anahtarı alır, kendi sistemine bir çıkış tanımlar |
| **A4 Yazılım Connector** | Ağda **zaten olan** PLC/sayaç/sürücü — agent müşterinin mevcut PC'sinde | Bir kurulum komutu çalıştırır |
| **A5 OEM Telematik** | Cat/Komatsu/John Deere/Volvo CE bulut API'si | OEM portalından API anahtarı verir |
| **A6 Maritime yazılım** | Gemide **zaten olan** Signal K sunucusu / AMS / NMEA ağı | Mevcut gemi PC'sine agent kurar |

### 3.2 Track B — Donanımlı: ne kapsıyor

| Yol | Neden donanım şart |
|---|---|
| **B0 Erişim Katmanı** | PLC var ama ağ portu yok — **haberleşme modülü / protokol gateway** gerekiyor. Neryth bunu **satmaz**, tespit eder ve yönlendirir (Bölüm 3.4) |
| **B1 Edge Agent kutusu** | Tesiste çalıştırılacak hiçbir bilgisayar yok |
| **B2 Akım kelepçesi** | Makinede elektronik yok — çalışma durumu fiziksel olarak ölçülmeli |
| **B3 Titreşim/sıcaklık sensörü** | Titreşim spektrumu yazılımla üretilemez |
| **B4 Denizcilik sertifikalı gateway** | IEC 60945 / IACS E10 tip onayı gerekiyor |
| **B5 Kestirimci katman** | B3 verisi olmadan anlamlı çalışmaz |

### 3.3 Track geçiş kapısı

Track B'ye geçmek için **tümü** sağlanmalı:

- [ ] A1–A8 fazlarının tamamı `neryth-tester` (A5) production gate'inden geçti
- [ ] En az 2 gerçek müşteride Track A üretimde çalışıyor
- [ ] DAS (Doğruluk Güvence Sistemi) 30 gün boyunca ≥%99.5 raporladı
- [ ] Track A'dan gelen saha geri bildirimleri Track B tasarımına işlendi

---

### 3.4 Erişim Merdiveni — "haberleşme modülü" nerede kaçınılmaz

Track A / Track B ayrımı ikili bir bölünme değil, **altı basamaklı bir merdivendir.** Her makine bu merdivenin bir basamağına düşer ve basamak, hem maliyeti hem müdahale riskini hem de kimin yapacağını belirler.

Bu bölüm, planın en çok yanlış anlaşılabilecek noktasını netleştirir: *"illa bir haberleşme modülü gerekecek mi?"* Cevap: **bazı makineler için evet — ama merdivenin en üstünde, son çare olarak, ve Neryth'in satmadığı bir şey olarak.**

#### 3.4.1 Merdiven

| Basamak | Makinede ne var | Çözüm | Tipik maliyet | Müdahale seviyesi | Track |
|---|---|---|---|---|---|
| **1** | Ethernet + açık protokol (OPC UA, Modbus TCP) | **Sadece yazılım** — A4 adaptörü | **$0** | Yok | **A** |
| **2** | Ethernet + tescilli protokol (S7comm, EtherNet/IP, FINS) | Sadece yazılım (protokol sürücüsü) | **$0** | Yok | **A** |
| **3** | Sadece seri port (RS-232 / RS-485, Modbus RTU) | **Seri→Ethernet dönüştürücü** (harici kutu) | ~$100–300 | Kablo takılır, PLC'ye dokunulmaz | **B0** |
| **4** | Tescilli programlama portu (MPI, Profibus DP, DH-485, Mitsubishi SC) | **Protokol gateway** (Anybus, Moxa MGate, HMS) — harici | ~$300–800 | Kablo takılır, PLC'ye dokunulmaz | **B0** |
| **5** | Hiç port yok, PLC yok, veya dokunmaya izin yok | **CT akım kelepçesi** | ~$120 | Kablonun etrafına kelepçe — makineye **hiç dokunulmaz** | **B2** |
| **6** | ⚠️ **PLC rack'ine haberleşme kartı** (Siemens CP 343-1 / CM 1241, AB 1756-EN2T) | **SON ÇARE** | **$500–1500** | **PLC durdurulur, pano açılır, PLC programı değişebilir** | **B0 — yalnızca partner** |

#### 3.4.2 Basamak 5 vs Basamak 6 — kritik karar

Sezgi "PLC'den veri alalım, en doğrusu bu" der. **Çoğu zaman yanlıştır.**

| | Basamak 5 (CT kelepçesi) | Basamak 6 (PLC haberleşme kartı) |
|---|---|---|
| Maliyet | ~$120 | $500–1500 (+ işçilik) |
| Üretim duruşu | Yok | **Var** — PLC durdurulur |
| PLC programına dokunma | Yok | **Genelde gerekir** (kart için data block, donanım konfigürasyonu) |
| Garanti / CE uygunluğu | Etkilenmez | **Risk altında** |
| Gemide klas onayı | Gerekmez | **Gerekebilir** |
| Sorumluluk | Düşük | Yüksek — elektrik yetkinliği şart |
| Ne verir | Çalışıyor/boşta/kapalı + **çalışma saati** | PLC'nin okuduğu her şey |

> **Ürün kuralı (KC-9):** Bir müşteriye Basamak 6 önerilmeden önce **"Basamak 5 yeterli mi?"** sorusu sistem tarafından sorulur ve cevabı kaydedilir. Çalışma saati + çalışıyor/durdu bilgisi ihtiyacı karşılıyorsa, Neryth **Basamak 5'i önerir** ve Basamak 6'yı "isteğe bağlı ileri seçenek" olarak gösterir.

Gerekçe: Neryth'in müşterilerinin çoğunda asıl ihtiyaç **çalışma saati otomasyonu**dur (mevcut Running Hours modülü). Bunun için PLC'ye dokunmak gereksiz bir risktir.

#### 3.4.3 Neryth'in rolü — dört adım, sıfır donanım satışı

İlke 6'nın (Bölüm 1.2) uygulaması:

```
1. TESPİT ET     Saha Anketi sihirbazı (A7.1) her makineye
                 bir Erişilebilirlik Sınıfı (1–6) atar.
                 Panel fotoğrafı + kullanıcı cevapları + otomatik keşif.

2. SÖYLE         Somut BOM üretilir:
                 "Bu makine Basamak 4. Moxa MGate 5103 veya
                  Anybus Communicator gerekiyor, ~€450.
                  PLC'ye dokunulmaz, sadece programlama portuna bağlanır."

3. YÖNLENDİR     Yerel otomasyon entegratörü partner ağına devredilir.
                 Kurulum, sorumluluk, garanti onlarda.
                 Neryth komisyon alabilir ama tedarik zincirine girmez.

4. HAZIR OL      Modül takıldığı anda Neryth tarafında SIFIR ek iş.
                 A4 adaptörü zaten Modbus/OPC UA konuşuyor.
                 Cihaz keşifte görünür, profil eşleşir, nokta oluşur.
```

> **Sonuç:** Haberleşme modülü Neryth ürününün bir parçası değil, **kurulum ön koşuludur** — tıpkı "internet bağlantısı gerekir" gibi. Bu ayrım korunmazsa Neryth farkında olmadan bir donanım entegratörüne dönüşür ve SaaS marjını kaybeder.

#### 3.4.4 Erişilebilirlik Sınıfı — veri modeli

Bu sınıflandırma bir veritabanı alanı olarak saklanır ki hem satış hem kurulum hem raporlama kullanabilsin:

```prisma
/// Basamak 1–6 (Bölüm 3.4.1). Part üzerinde DEĞİL — Part'a dokunmuyoruz.
/// Ayrı, hafif bir tablo. F2'nin 13 tablosuna ek 14. tablo.
model MachineAccessAssessment {
  id            String   @id @default(uuid())
  partId        String   @unique

  /// 1..6 — Erişim Merdiveni basamağı
  accessTier    Int
  /// Tespit yöntemi
  assessedBy    String   // "SURVEY_WIZARD" | "PHOTO_AI" | "AUTO_DISCOVERY" | "MANUAL"
  confidence    Float?   // AI tahmini ise güven skoru

  /// Tespit edilen protokol/port
  detectedProtocol TelemetryProtocol?
  detectedPortType String?  // "ETHERNET" | "RS485" | "RS232" | "MPI" | "PROFIBUS" | "NONE"

  /// Önerilen çözüm ve maliyet
  recommendedSolution String?   // "Moxa MGate 5103"
  estimatedCostEur    Float?
  /// KC-9: Basamak 5 alternatifi soruldu mu, cevap ne
  tier5Considered     Boolean  @default(false)
  tier5RejectedReason String?

  /// Partner yönlendirmesi
  referredToPartnerAt DateTime?
  partnerName         String?
  resolvedAt          DateTime?

  notes         String?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  part          Part     @relation(fields: [partId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "machine_access_part_company_fkey")

  companyId     String
  company       Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId    String
  facility      Facility @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "machine_access_facility_company_fkey")

  @@index([companyId, facilityId, accessTier])
  @@map("machine_access_assessments")
}
```

> **Karmaşıklık bütçesi güncellemesi:** Tablo sayısı 13 → **14**. Gerekçe: bu bilgi `Part` tablosuna eklenemez (dokunma listesi, KC-1) ve `TelemetrySource`'a da ait değil (kaynak henüz yok — değerlendirme kaynak *oluşmadan önce* yapılır). Bütçe **14'e revize edildi**, gerekçe kayda geçti.

#### 3.4.5 Tesis erişilebilirlik profili

Saha Anketi sonunda tesis geneli bir özet üretilir — bu, satış görüşmesinin ana aracıdır:

```
MARMARA TESİSİ · ERİŞİLEBİLİRLİK PROFİLİ

  Basamak 1–2 (yazılım yeter)        12 makine   ✓ Bugün bağlanabilir · $0
  Basamak 3–4 (harici gateway)        6 makine   ~€2.400 · partner kurulumu
  Basamak 5 (CT kelepçesi)            9 makine   ~$1.080 · basit montaj
  Basamak 6 (PLC kartı — son çare)    2 makine   ~€1.800 · ⚠ üretim duruşu gerekir
                                     ──────────
                                     29 makine

  ÖNERİ: Basamak 1–2'deki 12 makineyle BUGÜN başlayın ($0).
         Basamak 5'teki 9 makineyi ikinci aşamada ekleyin.
         Basamak 6'daki 2 makine için önce "kelepçe yeterli mi?" değerlendirmesi.
```

---

## 4. ORTAK TEMEL — F Fazları

Bu fazlar her iki track'in de ön koşuludur. Atlanamaz, paralelleştirilemez (F2 → F3 → F4 sıralı).

---

### F1 — Mevcut Şema Çakışma Analizi ve Dondurma

**Amaç:** Mevcut 3053 satırlık şemada telemetri ile çakışacak her noktayı tespit et, "dokunma" listesini dondur.
**Ön koşul:** Yok
**Donanım:** Yok
**Süre:** 2 gün
**Sorumlu ajan:** A1 (`neryth-analyst`) — READ-ONLY

#### Adımlar

**F1.1 — Mevcut telemetri-benzeri yapıların envanteri**

Aşağıdakiler şemada **zaten var** ve telemetri planı bunlarla çakışabilir:

| Mevcut yapı | Satır | Durum | Çakışma riski |
|---|---|---|---|
| `enum SensorType` | 1853 | 7 değer: TEMPERATURE, VIBRATION, PRESSURE, HUMIDITY, CURRENT, RPM, CUSTOM | **ORTA** — telemetri için yetersiz (debi, seviye, enerji, tork yok) |
| `enum DataSource` | 1863 | Tek değer: `MANUAL` | **DÜŞÜK** — değer eklemek kırıcı değil |
| `enum PredictionType` | 1867 | 5 değer | **YOK** |
| `model SensorReading` | 2573 | `partId` zorunlu, `facilityId` **nullable ve FK'sız**, kalite alanı yok, tek zaman damgası | **YÜKSEK** |
| `model SensorThreshold` | 2600 | `@@unique([partId, sensorType])` | **KRİTİK** |
| `model AnomalyLog` | 2623 | `sensorReadingId` FK ile `SensorReading`'e bağlı | **ORTA** |
| `model PredictionLog` | 2653 | | **YOK** |
| `model RunningHoursLog` | 983 | Manuel sayaç okuması | **ORTA** — otomatik okuma buraya da yazmalı |
| `Part.currentRunningHours` | 683 | Denormalize sayaç | **ORTA** — telemetri bunu güncellemeli |
| `model ApiKey` | 2436 | bcrypt hash + prefix + permissions JSON | **YOK** — desen kopyalanacak |
| `Company.features` (Json) | 350 | Feature flag JSON'u | **YOK** — modül yetkilendirmesi buradan |

**F1.2 — Kritik çakışmaların açıklaması**

**Çakışma #1 — `SensorThreshold.@@unique([partId, sensorType])` (KRİTİK)**

Bu kısıt, bir parçada aynı tipte **yalnızca bir eşik** olmasına izin verir. Gerçek dünyada bir motorda 4 sıcaklık noktası olabilir (soğutma suyu, yağ, egzoz, sargı). Bu kısıtı **kaldırmak kırıcı bir değişikliktir** (mevcut veriyle çakışabilir, mevcut kod bu tekilliğe güveniyor olabilir).

> **KARAR:** `SensorThreshold` tablosuna **dokunulmaz**. Yeni alarm kuralları ayrı bir `TelemetryAlarmRule` tablosunda tutulur ve `MeasurementPoint` bazlıdır (parça bazlı değil). Mevcut manuel eşik UI'ı çalışmaya devam eder.

**Çakışma #2 — `SensorReading.facilityId` nullable ve FK'sız (YÜKSEK)**

Diğer modeller (`DocumentEmbedding`, `System`, `Part`) composite FK `[facilityId, companyId]` kullanıyor. `SensorReading` kullanmıyor — bu bir izolasyon zayıflığı. Ama var olan satırlar `facilityId = null` olabilir; kolonu `NOT NULL` yapmak kırıcıdır.

> **KARAR:** `SensorReading`'e **dokunulmaz**. Yeni `TelemetryReading` tablosu doğru composite FK ile kurulur. `SensorReading` manuel girişler için yaşamaya devam eder. Okuma tarafında birleşik bir view sağlanır.

**Çakışma #3 — `SensorType` enum'u yetersiz (ORTA)**

7 değer telemetri için az. Ama enum'a değer eklemek Postgres'te kırıcı değil.

> **KARAR:** `SensorType`'a dokunulmaz (mevcut UI'ın seçenek listesi bozulmasın). Telemetri için ayrı, geniş `MeasurementClass` enum'u kurulur. İkisi arasında kod seviyesinde bir eşleme tablosu tutulur (`SENSOR_TYPE_TO_MEASUREMENT_CLASS`).

**F1.3 — "Dokunma" listesinin dondurulması**

Aşağıdaki nesneler V8 boyunca **değiştirilmez**:

```
DOKUNMA LİSTESİ (V8 boyunca donduruldu)
├── model SensorReading          — sadece OKU
├── model SensorThreshold        — sadece OKU
├── model AnomalyLog             — sadece OKU (yeni alarmlar TelemetryAlarmEvent'e)
├── model PredictionLog          — yazılabilir (mevcut şemayla uyumlu)
├── enum SensorType              — değer eklenmez
├── model RunningHoursLog        — yazılabilir (yeni kaynak alanı hariç, bkz. F2.6)
├── Part.currentRunningHours     — yazılabilir (servis üzerinden)
└── middleware/tenantResolver.ts — CLAUDE.md gereği zaten dokunulmaz
```

**F1.4 — Migration adlandırma ve geri alma kuralı**

- Format: `YYYYMMDDHHMMSS_telemetry_<konu>` (mevcut projede kullanılan desen)
- Her migration için **geri alma SQL'i** aynı klasörde `down.sql` olarak yazılır (Prisma otomatik üretmez)
- Her migration tek bir mantıksal değişiklik yapar; birleşik migration yasak

#### Veritabanı değişiklikleri
Yok — bu faz salt analiz.

#### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-F1-01` | Statik analiz | Dokunma listesindeki model/enum'ların git diff'te değişmediği | Diff boş |
| `T-F1-02` | Şema anlık görüntü | Mevcut şemanın SHA256'sı kaydedilir, her PR'da karşılaştırılır | Hash yalnızca onaylı migration'larda değişir |

#### Doğruluk kontrolü
Bu faz doğruluğa dolaylı katkı yapar: yanlış tabloya yazmak = ölçülemeyen veri. Dokunma listesi bunu engeller.

#### Araştırma notları

> **🔬 R-01 — Mevcut SensorReading kullanımı canlıda ne kadar?**
> **Ajan:** `general-purpose` (Explore)
> **Soru:** `SensorReading`, `SensorThreshold`, `AnomalyLog` tablolarını okuyan/yazan tüm backend ve frontend kodunu bul. Kaç endpoint, kaç UI ekranı bağlı? Herhangi biri `@@unique([partId, sensorType])` tekilliğine mantıksal olarak güveniyor mu?
> **Çıktı:** Dosya + satır listesi, bağımlılık haritası, "bu tabloları donduramayız" gerekçesi varsa uyarı.
> **Bloklar:** F2 tasarımının kesinleşmesi

> **🔬 R-02 — Üretim veritabanında mevcut telemetri verisi hacmi**
> **Ajan:** manuel (Kaan, SSH tünel üzerinden)
> **Soru:** `sensor_readings` tablosunda kaç satır var? `facility_id IS NULL` olan kaç satır var? Bu, migration stratejisini belirler.
> **Çıktı:** Satır sayıları. `facility_id IS NULL` sayısı 0 ise, ileride (V9) güvenle NOT NULL yapılabilir.

#### Kabul kriterleri (DoD)
- [ ] Çakışma tablosu tamamlandı ve her satır için karar verildi
- [ ] Dokunma listesi `docs/plans/telemetry/FROZEN_SCHEMA.md` olarak commit edildi
- [ ] R-01 ve R-02 sonuçları dokümana işlendi
- [ ] A0 (PM) onayı alındı

#### Riskler
| Risk | Azaltma |
|---|---|
| R-01 mevcut kodun tekilliğe güvendiğini gösterirse | Yeni tablo yaklaşımı zaten bunu çözüyor — plan değişmez |
| Üretimde çok fazla `facility_id IS NULL` satırı | Backfill script'i V9'a ertelenir, V8'i etkilemez |

---

### F2 — Sıfır-Çakışma Veritabanı Tasarımı

**Amaç:** Telemetri için gereken tüm tabloları, mevcut şemaya hiç dokunmadan, minimum karmaşıklıkla tasarla.
**Ön koşul:** F1
**Donanım:** Yok
**Süre:** 1 hafta
**Sorumlu ajan:** A1 (tasarım) → A2 (`neryth-fixer`, uygulama) → gate A4 (`fixer-control`)

#### Tasarım felsefesi

**Üç katman, on iki tablo, sıfır mevcut-tablo değişikliği.**

```
KATMAN 3 — KAYNAK & KİMLİK       TelemetrySource · DeviceCredential · DeviceProfile
KATMAN 2 — SEMANTİK              MeasurementPoint · MeasurementPointBaseline · TagMappingSuggestion
KATMAN 1 — VERİ                  TelemetryReading · TelemetryReadingRollup · TelemetryIngestDeadLetter
KATMAN 0 — KALİTE & ALARM        TelemetryQualityReport · TelemetryAlarmRule · TelemetryAlarmEvent
```

#### Adımlar

**F2.1 — Yeni enum'lar (9 adet, hepsi yeni — mevcut hiçbiri değişmiyor)**

```prisma
// ============================================
// V8: TELEMETRY — ENUMS (tamamı yeni)
// ============================================

/// Verinin Neryth'e hangi yoldan geldiği
enum TelemetrySourceKind {
  DERIVED          // A1 — Neryth'in kendi verisinden türetildi, hiç dış kaynak yok
  VISION_OCR       // A2 — telefon fotoğrafından okundu
  REST_PUSH        // A3 — müşteri sistemi REST ile itti
  MQTT_PUSH        // A3 — müşteri sistemi MQTT ile itti
  AGENT_SOFTWARE   // A4/A6 — mevcut müşteri PC'sinde çalışan agent
  OEM_API          // A5 — OEM bulut API'sinden çekildi
  AGENT_HARDWARE   // B1 — Neryth Edge Box
  MANUAL_BRIDGE    // mevcut SensorReading'den köprülendi (geriye uyum)
}

/// Fiziksel/mantıksal protokol
enum TelemetryProtocol {
  INTERNAL_DERIVED
  VISION_OCR
  HTTP_REST
  MQTT_PLAIN
  MQTT_SPARKPLUG_B
  MODBUS_TCP
  MODBUS_RTU
  OPC_UA
  BACNET_IP
  SIGNALK
  NMEA_2000
  NMEA_0183
  J1939
  AEMP_REST
  CSV_IMPORT
}

/// Kaynak yaşam döngüsü
enum TelemetrySourceStatus {
  PENDING_CLAIM    // claim code üretildi, henüz eşleşmedi
  ONLINE
  OFFLINE
  DISABLED         // kullanıcı kapattı
  ERROR
  REVOKED          // kimlik iptal edildi
}

/// OPC UA StatusCode esinli okuma kalitesi
enum ReadingQuality {
  GOOD
  UNCERTAIN
  BAD
}

/// Ölçüm sınıfı — SensorType'tan geniş, onunla çakışmaz
enum MeasurementClass {
  TEMPERATURE
  PRESSURE
  VIBRATION_VELOCITY
  VIBRATION_ACCELERATION
  CURRENT
  VOLTAGE
  POWER_ACTIVE
  ENERGY_TOTAL
  FLOW_RATE
  LEVEL
  SPEED_RPM
  RUNNING_HOURS
  FUEL_RATE
  FUEL_LEVEL
  TORQUE
  LOAD_PERCENT
  HUMIDITY
  POSITION_GEO
  MACHINE_STATE
  FAULT_CODE
  CYCLE_COUNT
  OTHER
}

/// Home Assistant state_class deseni — toplam mı anlık mı
enum ValueKind {
  MEASUREMENT        // anlık değer (sıcaklık)
  TOTAL              // sıfırlanabilir toplam
  TOTAL_INCREASING   // monoton artan sayaç (çalışma saati) — taşma tespiti gerekir
  STATE              // ayrık durum
  EVENT              // olay/arıza kodu
}

enum AlarmSeverity {
  INFO
  WARNING
  CRITICAL
}

enum AlarmState {
  PENDING        // eşik aşıldı ama debounce süresi dolmadı
  ACTIVE
  ACKNOWLEDGED
  CLEARED
  SUPPRESSED     // alarm flood koruması bastırdı
}

/// DAS — doğruluk raporu sonucu
enum QualityVerdict {
  PASS           // ≥ %99.5
  DEGRADED       // %95 – %99.5
  FAIL           // < %95
  INSUFFICIENT   // yeterli örnek yok
}
```

**Mevcut enum'a tek dokunuş (additive, kırıcı değil):**

```prisma
enum DataSource {
  MANUAL
  TELEMETRY   // YENİ — otomatik telemetriden köprülenen SensorReading satırları için
}
```
> Postgres'te `ALTER TYPE "DataSource" ADD VALUE 'TELEMETRY';` — kırıcı değildir, geri alınamaz (kabul edilebilir).

**F2.2 — KATMAN 3: Kaynak & Kimlik tabloları**

```prisma
/// Bir telemetri kaynağı = bir connector örneği (agent, API poller, push endpoint)
model TelemetrySource {
  id          String                @id @default(uuid())
  name        String                // "Üretim Hattı 1 Agent", "Cat VisionLink"
  kind        TelemetrySourceKind
  protocol    TelemetryProtocol
  status      TelemetrySourceStatus @default(PENDING_CLAIM)

  /// Bağlantı yapılandırması — ASLA sır içermez, sırlar DeviceCredential'da
  config      Json                  @default("{}")

  /// Sağlık
  lastSeenAt      DateTime?
  lastErrorAt     DateTime?
  lastErrorMessage String?
  consecutiveErrors Int             @default(0)

  /// Agent sürüm bilgisi (A4/B1)
  agentVersion    String?
  agentPlatform   String?           // "linux-x64", "win32-x64"

  isActive    Boolean               @default(true)
  createdAt   DateTime              @default(now())
  updatedAt   DateTime              @updatedAt
  deletedAt   DateTime?

  companyId   String
  company     Company               @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId  String
  facility    Facility              @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "telemetry_sources_facility_company_fkey")

  createdById String?
  createdBy   User?                 @relation(fields: [createdById], references: [id], onDelete: SetNull)

  credentials       DeviceCredential[]
  measurementPoints MeasurementPoint[]
  deadLetters       TelemetryIngestDeadLetter[]

  @@unique([id, companyId])
  @@index([companyId, facilityId, isActive])
  @@index([companyId, status])
  @@map("telemetry_sources")
}

/// Cihaz kimliği — ApiKey deseninin telemetri sürümü.
/// ApiKey'den ayrı çünkü: tesise kapsamlı, claim-code akışı var, farklı rotasyon ömrü.
model DeviceCredential {
  id          String    @id @default(uuid())

  /// Kullanıcıya BİR KEZ gösterilen düz metin token'ın bcrypt hash'i
  tokenHash   String    @unique
  /// İlk 12 karakter — UI'da tanımlama için: "nry_dev_a1b2..."
  prefix      String

  /// 6 haneli eşleştirme kodu (yalnızca PENDING_CLAIM aşamasında geçerli)
  claimCode        String?   @unique
  claimCodeExpiresAt DateTime?
  claimedAt        DateTime?
  claimedFromIp    String?

  /// İzinler — telemetri için daima salt-okunur yazma: ["ingest:telemetry"]
  permissions Json      @default("[\"ingest:telemetry\"]")

  lastUsedAt  DateTime?
  expiresAt   DateTime?
  revokedAt   DateTime?
  revokedReason String?
  rotatedFromId String?   // önceki kimlik (rotasyon izi)

  rateLimitPerMinute Int  @default(600)

  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  sourceId    String
  source      TelemetrySource @relation(fields: [sourceId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "device_credentials_source_company_fkey")

  companyId   String
  company     Company   @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId  String
  facility    Facility  @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "device_credentials_facility_company_fkey")

  @@index([companyId, facilityId])
  @@index([prefix])
  @@index([claimCode])
  @@map("device_credentials")
}

/// Cihaz profil kütüphanesi — hazır register haritaları.
/// companyId NULL = küresel/Neryth tarafından bakımı yapılan profil.
/// companyId dolu = müşteriye özel profil (küresel profili override edebilir).
model DeviceProfile {
  id            String   @id @default(uuid())
  vendor        String   // "ABB", "Schneider Electric", "Siemens"
  model         String   // "ACS580", "PM5560", "S7-1500"
  protocol      TelemetryProtocol
  /// Nokta tanımları — MeasurementPoint şablonları
  pointTemplates Json    // [{ canonicalName, measurementClass, unit, rawTag, scaling, valueKind }]
  /// Tanıma ipuçları — otomatik keşifte eşleştirmek için
  detectionHints Json    @default("{}")  // { macOuiPrefixes:[], opcUaServerName:"", modbusDeviceId:"" }
  version       Int      @default(1)
  verifiedAt    DateTime?   // gerçek cihazda doğrulandı mı
  verifiedBy    String?
  isActive      Boolean  @default(true)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  companyId     String?
  company       Company? @relation(fields: [companyId], references: [id], onDelete: Cascade)

  @@unique([vendor, model, protocol, version, companyId])
  @@index([vendor, model])
  @@index([companyId])
  @@map("device_profiles")
}
```

**F2.3 — KATMAN 2: Semantik tablolar**

```prisma
/// Kanonik ölçüm noktası ("tag"). Bir Part'a bağlıdır ama Part zorunlu değildir
/// (tesis seviyesi ölçümler için: ana pano enerjisi, ortam sıcaklığı).
model MeasurementPoint {
  id              String            @id @default(uuid())

  /// Signal K tarzı nokta yolu: "engine.coolant.temperature"
  canonicalName   String
  displayName     String
  measurementClass MeasurementClass
  /// UCUM kodu: "Cel", "bar", "m3/h", "kW.h"
  canonicalUnit   String
  valueKind       ValueKind         @default(MEASUREMENT)
  dataType        String            @default("DOUBLE")   // DOUBLE|INT|BOOLEAN|STRING

  /// Kaynak izleri — hata ayıklama için ASLA silinmez
  sourceRawTag    String?           // "%MW120", "ns=2;s=Temp1", PGN/SPN
  sourceUnit      String?           // kaynağın verdiği birim (UCUM'a dönüştürülmeden önce)

  /// Ham → mühendislik birimi dönüşümü
  scaling         Json?             // { factor, offset, wordOrder, signed, bitOffset }
  /// Kiracı tarafından düzenlenebilir JSONata ifadesi
  mappingExpr     String?
  /// Depolama sıkıştırma
  deadband        Json?             // { type, valueThreshold, maxIntervalSec }

  /// Beklenen örnekleme aralığı — DAS completeness hesabı bunu kullanır
  expectedIntervalSec Int?
  /// Makul değer aralığı — DAS plausibility kontrolü
  plausibleMin    Float?
  plausibleMax    Float?
  maxRateOfChange Float?            // birim/saniye

  /// Sparkplug tarzı numerik alias (kompakt canlı güncelleme)
  aliasId         Int?

  /// KC-6: bu null iken alarm üretilmez
  baselineCompletedAt DateTime?

  /// Devreye alma doğrulaması (DAS katman 1)
  commissionedAt      DateTime?
  commissionedById    String?
  commissioningNote   String?

  isActive        Boolean           @default(true)
  createdAt       DateTime          @default(now())
  updatedAt       DateTime          @updatedAt
  deletedAt       DateTime?

  sourceId        String
  source          TelemetrySource   @relation(fields: [sourceId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "measurement_points_source_company_fkey")

  /// Opsiyonel — tesis seviyesi ölçümler için null
  partId          String?
  part            Part?             @relation(fields: [partId, companyId], references: [id, companyId], onDelete: SetNull, onUpdate: NoAction, map: "measurement_points_part_company_fkey")

  companyId       String
  company         Company           @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId      String
  facility        Facility          @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "measurement_points_facility_company_fkey")

  baseline        MeasurementPointBaseline?
  alarmRules      TelemetryAlarmRule[]
  alarmEvents     TelemetryAlarmEvent[]
  qualityReports  TelemetryQualityReport[]
  mappingSuggestions TagMappingSuggestion[]

  @@unique([id, companyId])
  @@unique([sourceId, canonicalName])
  @@index([companyId, facilityId, isActive])
  @@index([companyId, partId])
  @@index([companyId, measurementClass])
  @@map("measurement_points")
}

/// Baseline istatistikleri — alarm kapısının dayanağı
model MeasurementPointBaseline {
  id            String   @id @default(uuid())
  pointId       String   @unique

  windowStart   DateTime
  windowEnd     DateTime
  sampleCount   Int
  mean          Float
  stdDev        Float
  p05           Float
  p50           Float
  p95           Float
  min           Float
  max           Float
  /// Baseline sırasında gözlenen doğal değişkenlik — eşik önerisi bundan türetilir
  suggestedWarningLow   Float?
  suggestedWarningHigh  Float?
  suggestedCriticalLow  Float?
  suggestedCriticalHigh Float?

  computedAt    DateTime @default(now())

  point         MeasurementPoint @relation(fields: [pointId], references: [id], onDelete: Cascade)

  companyId     String
  company       Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId    String
  facility      Facility @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "mp_baselines_facility_company_fkey")

  @@index([companyId, facilityId])
  @@map("measurement_point_baselines")
}

/// AI tag eşleme önerileri — KC-5 gereği denetim izi
model TagMappingSuggestion {
  id            String    @id @default(uuid())

  rawTag        String
  rawContext    Json      @default("{}")   // { plcComment, opcUaDisplayName, unitHint, ... }

  suggestedCanonicalName String
  suggestedClass         MeasurementClass
  suggestedUnit          String
  suggestedScaling       Json?
  confidence             Float             // 0..1

  /// Onay durumu — KC-5
  status        String    @default("PENDING")  // PENDING|ACCEPTED|REJECTED|MODIFIED
  reviewedById  String?
  reviewedAt    DateTime?
  reviewNote    String?

  /// Kabul edilirse oluşan nokta
  pointId       String?
  point         MeasurementPoint? @relation(fields: [pointId], references: [id], onDelete: SetNull)

  /// Model izlenebilirliği
  modelName     String            // "text-embedding-3-small"
  modelVersion  String?

  createdAt     DateTime  @default(now())

  companyId     String
  company       Company   @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId    String
  facility      Facility  @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "tag_suggestions_facility_company_fkey")

  @@index([companyId, facilityId, status])
  @@map("tag_mapping_suggestions")
}
```

**F2.4 — KATMAN 1: Veri tabloları**

```prisma
/// Ham telemetri okuması. Faz A3'te düz Postgres partition,
/// Faz B5'te TimescaleDB hypertable'a dönüştürülür (bkz. F2.7).
model TelemetryReading {
  pointId          String
  /// Cihaz/PLC saati — birincil zaman ekseni
  sourceTimestamp  DateTime
  /// Agent/gateway saati
  gatewayTimestamp DateTime?
  /// Neryth alım saati
  serverTimestamp  DateTime      @default(now())

  valueNumeric     Float?
  valueText        String?       // STATE / FAULT_CODE için
  valueBool        Boolean?

  quality          ReadingQuality @default(GOOD)
  qualitySubStatus String?        // "ClockSkew" | "OutOfRange" | "Frozen" | "SensorFailure"

  /// Store-and-forward sonrası geri oynatılan veri
  isHistorical     Boolean        @default(false)

  /// Idempotency: sha256(pointId|sourceTimestamp|rawValue)
  ingestId         String

  companyId        String
  facilityId       String

  @@id([pointId, sourceTimestamp])
  @@unique([ingestId])
  @@index([companyId, facilityId, sourceTimestamp])
  @@index([pointId, sourceTimestamp(sort: Desc)])
  @@map("telemetry_readings")
}

/// Saatlik özet. A8 dashboard ve B5 kestirimci katman BUNU okur, ham tabloyu değil.
model TelemetryReadingRollup {
  pointId       String
  bucketStart   DateTime
  bucketSize    String     // "1h" | "1d"

  avgValue      Float?
  minValue      Float?
  maxValue      Float?
  firstValue    Float?
  lastValue     Float?
  sampleCount   Int
  badCount      Int        @default(0)
  uncertainCount Int       @default(0)
  /// TOTAL_INCREASING noktalar için dönem farkı (taşma düzeltilmiş)
  deltaValue    Float?

  computedAt    DateTime   @default(now())

  companyId     String
  facilityId    String

  @@id([pointId, bucketStart, bucketSize])
  @@index([companyId, facilityId, bucketStart])
  @@map("telemetry_reading_rollups")
}

/// Reddedilen/bozuk payload karantinası — sessizce veri kaybetme
model TelemetryIngestDeadLetter {
  id            String   @id @default(uuid())
  sourceId      String?
  source        TelemetrySource? @relation(fields: [sourceId], references: [id], onDelete: SetNull)

  rawPayload    Json
  reason        String   // "SCHEMA_INVALID" | "UNKNOWN_POINT" | "AUTH_SCOPE" | "RATE_LIMIT" | "DUPLICATE"
  detail        String?
  receivedAt    DateTime @default(now())
  resolvedAt    DateTime?
  resolvedById  String?

  companyId     String
  company       Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId    String?

  @@index([companyId, receivedAt])
  @@index([companyId, reason])
  @@map("telemetry_ingest_dead_letters")
}
```

**F2.5 — KATMAN 0: Kalite & Alarm tabloları**

```prisma
/// DAS — günlük doğruluk raporu. %99.5 SLO'sunun ölçüm yeri.
model TelemetryQualityReport {
  id                String         @id @default(uuid())
  pointId           String
  point             MeasurementPoint @relation(fields: [pointId], references: [id], onDelete: Cascade)

  reportDate        DateTime       @db.Date

  /// Üç boyut — hepsi 0..1
  completeness      Float          // alınan örnek / beklenen örnek
  correctness       Float          // referansla ±tolerans içindeki örnek oranı
  freshness         Float          // tazelik eşiği içindeki örnek oranı
  /// Bileşik skor = min(completeness, correctness, freshness)
  compositeScore    Float
  verdict           QualityVerdict

  expectedSamples   Int
  receivedSamples   Int
  goodSamples       Int
  uncertainSamples  Int
  badSamples        Int
  duplicateSamples  Int
  outOfOrderSamples Int

  /// Referans karşılaştırması (manuel spot okuma varsa)
  referenceChecks   Int            @default(0)
  referenceFailures Int            @default(0)
  maxAbsDeviationPct Float?

  computedAt        DateTime       @default(now())

  companyId         String
  company           Company        @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId        String
  facility          Facility       @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "telemetry_quality_facility_company_fkey")

  @@unique([pointId, reportDate])
  @@index([companyId, facilityId, reportDate])
  @@index([companyId, verdict, reportDate])
  @@map("telemetry_quality_reports")
}

/// Alarm kuralı — SensorThreshold'dan AYRI (F1 Çakışma #1)
model TelemetryAlarmRule {
  id              String        @id @default(uuid())
  pointId         String
  point           MeasurementPoint @relation(fields: [pointId], references: [id], onDelete: Cascade)

  name            String

  /// İki seviyeli eşik — KC zorunlu, tek seviye seçeneği yok
  warningLow      Float?
  warningHigh     Float?
  criticalLow     Float?
  criticalHigh    Float?

  /// Debounce — eşik bu süre boyunca aşılı kalmalı
  holdSeconds     Int           @default(90)
  /// Histerezis — temizlenme için eşiğin bu kadar altına inmeli
  clearHysteresis Float?

  /// İş emri otomasyonu
  autoCreateWorkOrder Boolean   @default(false)
  workOrderPriority   String?   // WorkOrderPriority değeri (string olarak, gevşek bağlı)
  workOrderTemplate   Json?

  enabled         Boolean       @default(true)
  createdAt       DateTime      @default(now())
  updatedAt       DateTime      @updatedAt

  companyId       String
  company         Company       @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId      String
  facility        Facility      @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "telemetry_alarm_rules_facility_company_fkey")

  events          TelemetryAlarmEvent[]

  @@index([companyId, facilityId, enabled])
  @@index([pointId])
  @@map("telemetry_alarm_rules")
}

/// Alarm olayı örneği
model TelemetryAlarmEvent {
  id              String        @id @default(uuid())
  ruleId          String
  rule            TelemetryAlarmRule @relation(fields: [ruleId], references: [id], onDelete: Cascade)
  pointId         String
  point           MeasurementPoint @relation(fields: [pointId], references: [id], onDelete: Cascade)

  severity        AlarmSeverity
  state           AlarmState    @default(PENDING)

  triggeredAt     DateTime
  triggerValue    Float
  activatedAt     DateTime?     // debounce sonrası
  acknowledgedAt  DateTime?
  acknowledgedById String?
  clearedAt       DateTime?
  clearValue      Float?

  /// ISA-18.2 flood koruması — bastırıldıysa nedeni
  suppressedReason String?      // "ALARM_FLOOD" | "BASELINE_INCOMPLETE" | "QUALITY_BAD" | "MODULE_DISABLED"

  /// Oluşan iş emri
  workOrderId     String?

  /// LLM açıklaması (B5)
  explanation     String?

  createdAt       DateTime      @default(now())

  companyId       String
  company         Company       @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId      String
  facility        Facility      @relation(fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: NoAction, map: "telemetry_alarm_events_facility_company_fkey")

  @@index([companyId, facilityId, state, triggeredAt])
  @@index([pointId, triggeredAt(sort: Desc)])
  @@map("telemetry_alarm_events")
}
```

**F2.6 — Mevcut yapıya köprü (dokunmadan bağlanma)**

Telemetri mevcut modüllere **servis katmanından** bağlanır, şemadan değil:

| Bağlantı | Nasıl | Mevcut tabloya etki |
|---|---|---|
| Çalışma saati otomasyonu | `RUNNING_HOURS` sınıfı bir nokta güncellendiğinde `RunningHoursLog` satırı yazılır + `Part.currentRunningHours` güncellenir | Yalnızca **INSERT/UPDATE** — şema değişmez |
| Manuel-otomatik birleşik görünüm | Postgres `VIEW unified_readings` — `sensor_readings` UNION `telemetry_readings` | Yalnızca okuma view'ı, tablo değişmez |
| Otomatik iş emri | `TelemetryAlarmEvent` → mevcut `WorkOrder` oluşturma servisi çağrılır | Mevcut WO akışı aynen kullanılır |
| Eski anomali kaydı | `AnomalyLog` **yazılmaz**; yeni alarmlar `TelemetryAlarmEvent`'e gider | Dokunulmaz |

```sql
-- Birleşik okuma view'ı (yalnızca SELECT)
CREATE OR REPLACE VIEW unified_readings AS
SELECT
  'manual'::text            AS origin,
  sr.id                     AS reading_id,
  sr.company_id, sr.facility_id, sr.part_id,
  NULL::text                AS point_id,
  sr.sensor_type::text      AS measurement,
  sr.value                  AS value_numeric,
  sr.unit,
  'GOOD'::text              AS quality,
  sr.recorded_at            AS source_timestamp
FROM sensor_readings sr
UNION ALL
SELECT
  'telemetry'::text,
  tr.ingest_id,
  tr.company_id, tr.facility_id, mp.part_id,
  tr.point_id,
  mp.measurement_class::text,
  tr.value_numeric,
  mp.canonical_unit,
  tr.quality::text,
  tr.source_timestamp
FROM telemetry_readings tr
JOIN measurement_points mp ON mp.id = tr.point_id;
```

**F2.7 — Partition stratejisi (TimescaleDB'ye hazır)**

Faz A3'te düz Postgres native partition ile başlanır; TimescaleDB Faz B5'te devreye alınır. Böylece TSL lisans onayı gecikirse plan durmaz.

```sql
-- A3'te: aylık range partition
CREATE TABLE telemetry_readings (
  ... -- Prisma'nın ürettiği kolonlar
) PARTITION BY RANGE (source_timestamp);

-- pg_partman ile otomatik partition yönetimi
SELECT partman.create_parent(
  p_parent_table := 'public.telemetry_readings',
  p_control      := 'source_timestamp',
  p_type         := 'native',
  p_interval     := '1 month',
  p_premake      := 3
);

-- B5'te (opsiyonel, TSL onayı sonrası): hypertable'a geçiş
-- SELECT create_hypertable('telemetry_readings','source_timestamp', migrate_data => true);
```

**F2.8 — Company ve Facility ilişki eklemeleri**

Prisma'da yeni tablolar için `Company` ve `Facility` modellerine **yalnızca ilişki alanı** eklenir. Bu, veritabanı şemasını değiştirmez (Prisma ilişki alanları sanal).

```prisma
model Company {
  // ... mevcut alanlar aynen ...

  // V8: Telemetry
  telemetrySources         TelemetrySource[]
  deviceCredentials        DeviceCredential[]
  deviceProfiles           DeviceProfile[]
  measurementPoints        MeasurementPoint[]
  measurementPointBaselines MeasurementPointBaseline[]
  tagMappingSuggestions    TagMappingSuggestion[]
  telemetryIngestDeadLetters TelemetryIngestDeadLetter[]
  telemetryQualityReports  TelemetryQualityReport[]
  telemetryAlarmRules      TelemetryAlarmRule[]
  telemetryAlarmEvents     TelemetryAlarmEvent[]
}

model Facility {
  // ... mevcut alanlar aynen ...

  // V8: Telemetry
  telemetrySources          TelemetrySource[]
  deviceCredentials         DeviceCredential[]
  measurementPoints         MeasurementPoint[]
  measurementPointBaselines MeasurementPointBaseline[]
  tagMappingSuggestions     TagMappingSuggestion[]
  telemetryQualityReports   TelemetryQualityReport[]
  telemetryAlarmRules       TelemetryAlarmRule[]
  telemetryAlarmEvents      TelemetryAlarmEvent[]
}

model Part {
  // ... mevcut alanlar aynen ...
  measurementPoints MeasurementPoint[]   // V8: opsiyonel bağ
}
```

> **Kritik:** `Company`/`Facility`/`Part` modellerine **sadece bu satırlar** eklenir. Başka hiçbir alan eklenmez, değiştirilmez, silinmez.

#### Veritabanı değişiklikleri

| Migration | İçerik | Kırıcı mı |
|---|---|---|
| `20260901000000_telemetry_enums` | 9 yeni enum + `DataSource` içine `TELEMETRY` değeri | Hayır (additive) |
| `20260901000100_telemetry_core_tables` | `telemetry_sources`, `device_credentials`, `device_profiles` | Hayır (yeni tablo) |
| `20260901000200_telemetry_semantic_tables` | `measurement_points`, `measurement_point_baselines`, `tag_mapping_suggestions` | Hayır |
| `20260901000300_telemetry_data_tables` | `telemetry_readings` (partitioned), `telemetry_reading_rollups`, `telemetry_ingest_dead_letters` | Hayır |
| `20260901000400_telemetry_quality_alarm` | `telemetry_quality_reports`, `telemetry_alarm_rules`, `telemetry_alarm_events` | Hayır |
| `20260901000500_telemetry_unified_view` | `unified_readings` view | Hayır |

**Toplam yeni tablo: 12** (karmaşıklık bütçesi sınırında — aşılmadı)
**Toplam yeni enum: 9** (bütçe sınırında)
**Mevcut tabloda değişiklik: 0**
**Mevcut enum'a eklenen değer: 1** (`DataSource.TELEMETRY`)

#### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-F2-01` | Migration | Tüm migration'lar boş DB'de sırayla çalışır | 0 hata |
| `T-F2-02` | Migration | Üretim şeması **anlık görüntüsü** üzerinde çalışır | 0 hata, 0 veri kaybı |
| `T-F2-03` | Şema lint | Her yeni tabloda `companyId` NOT NULL + `facilityId` composite FK var | 12/12 tablo geçer |
| `T-F2-04` | Şema lint | Dokunma listesindeki nesneler değişmemiş | Diff boş |
| `T-F2-05` | Geri alma | Her migration'ın `down.sql`'i çalışır ve şemayı önceki hâle döndürür | Hash eşleşir |
| `T-F2-06` | Birim | `unified_readings` view'ı hem manuel hem telemetri satırı döndürür | Her iki origin de mevcut |
| `T-F2-07` | Birim | `ingestId` tekilliği çift yazımı engeller | 2. INSERT reddedilir |
| `T-F2-08` | Birim | Partition otomatik oluşturma (pg_partman) 3 ay ileriyi hazırlar | 3 partition mevcut |
| `T-F2-09` | Performans | 10M satır `telemetry_readings`'te son 24 saat sorgusu | < 200 ms |
| `T-F2-10` | Bütünlük | Facility silinince ilgili telemetri satırları cascade siliniyor | Artık satır yok |

#### Doğruluk kontrolü
Bu faz doğruluğun **ölçülebilir olmasını** sağlar: `quality`, üç zaman damgası, `ingestId`, `TelemetryQualityReport` alanları olmadan %99.5 iddiası doğrulanamaz.

#### Araştırma notları

> **🔬 R-03 — pg_partman üretim sunucusunda kurulu mu?**
> **Ajan:** manuel (Kaan) veya `general-purpose`
> **Soru:** Self-hosted Postgres 16'da `pg_partman` eklentisi var mı? Yoksa kurulumu ne gerektiriyor? Alternatif: Prisma tarafında elle aylık partition oluşturan bir BullMQ cron.
> **Çıktı:** Kurulu/değil + kurulum adımları veya alternatif tasarım.
> **Bloklar:** F2.7

> **🔬 R-04 — Prisma partitioned table desteği**
> **Ajan:** `general-purpose`
> **Soru:** Prisma 5, `PARTITION BY RANGE` ile oluşturulmuş bir tabloyu modelleyebiliyor mu? `@@id([pointId, sourceTimestamp])` composite PK partition key ile uyumlu mu? Bilinen tuzaklar neler? `prisma db pull` partition'ları nasıl görüyor?
> **Çıktı:** Uyumluluk raporu + gerekiyorsa `migration.sql` elle yazma stratejisi.
> **Bloklar:** F2.7, A3

> **🔬 R-05 — TimescaleDB TSL lisansı çok-kiracılı SaaS için uygun mu?**
> **Ajan:** `general-purpose` + hukuki inceleme
> **Soru:** Tiger Data License (TSL) altındaki özellikler (sıkıştırma, hypercore, continuous aggregate) Neryth gibi self-hosted çok-kiracılı bir SaaS ürünü içinde kullanılabilir mi? `tigerdata.com/legal/licenses` metnini oku. Kısıt yalnızca "TimescaleDB'yi DBaaS olarak sunmak" mı?
> **Çıktı:** Net evet/hayır + alıntılanan lisans maddesi.
> **Bloklar:** B5 (A fazlarını bloklamaz — bu yüzden düz partition ile başlıyoruz)

#### Kabul kriterleri (DoD)
- [ ] 12 tablo + 9 enum şemaya eklendi, `npx prisma validate` temiz
- [ ] `npx tsc --noEmit` backend'de 0 hata
- [ ] T-F2-01…T-F2-10 tamamı yeşil
- [ ] Üretim şema anlık görüntüsü üzerinde migration provası yapıldı
- [ ] Her migration için `down.sql` yazıldı ve test edildi
- [ ] A4 (`fixer-control`) 14 adımlı denetim geçti

#### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| Prisma partitioned table ile uyumsuz | Orta | R-04 sonucuna göre `migration.sql` elle yazılır, Prisma modeli `@@ignore` yerine raw repository ile okunur |
| 12 tablo fazla karmaşık | Düşük | Her tablonun tek sorumluluğu var; birleştirme denemesi karmaşıklığı artırır |
| Composite FK performansı | Düşük | T-F2-09 ile ölçülür; gerekirse ek index |

---

### F3 — Güvenlik ve İzolasyon Modeli

**Amaç:** Telemetri verisinin başka bir şirket veya yetkisiz kişi tarafından **hiçbir koşulda** görülememesini garanti et.
**Ön koşul:** F2
**Donanım:** Yok
**Süre:** 1 hafta
**Sorumlu ajan:** A3 (`neryth-cybersec`) → gate A4 + A5

#### Tehdit modeli

| # | Tehdit | Vektör | Savunma |
|---|---|---|---|
| TM-1 | Kiracılar arası veri sızıntısı | Eksik `companyId` filtresi bir sorguda | 5 katmanlı savunma (aşağıda) |
| TM-2 | Tesisler arası sızıntı | Kullanıcı atanmadığı tesisin verisini görür | `facilityResolver` + RLS + repository zorunlu parametre |
| TM-3 | Cihaz token'ı çalınıp başka tesise veri basma | Token sızıntısı | Token tesise kapsamlı; farklı `facilityId` payload'ı **reddedilir**, dead-letter'a düşer |
| TM-4 | AI tag eşlemede embedding sızıntısı | pgvector sorgusunda filtre yok | Zorunlu `companyId + facilityId` filtresi + test |
| TM-5 | Connector sırlarının açığa çıkması | `TelemetrySource.config` içinde şifre | Sırlar **asla** config'te tutulmaz; ayrı şifreli alan |
| TM-6 | Raw SQL ile izolasyon atlatma | Hypertable/partition sorguları | Tek repository sınıfı + kod taraması testi |
| TM-7 | Yetkisiz kullanıcı telemetri sayfasını görür | RBAC eksikliği | Rol matrisi (aşağıda) |
| TM-8 | Dead-letter kuyruğunda başka kiracının payload'ı | Hatalı yönlendirme | Dead-letter da `companyId` zorunlu |

#### Adımlar

**F3.1 — Beş katmanlı izolasyon savunması**

```
KATMAN 1  Şema         Her tabloda companyId NOT NULL + facilityId composite FK
KATMAN 2  Prisma       req.tenantPrisma extension — otomatik companyId enjeksiyonu
KATMAN 3  Repository   TelemetryRepository — raw SQL'e tek giriş, companyId+facilityId
                       zorunlu fonksiyon parametresi (opsiyonel değil)
KATMAN 4  Postgres RLS Row Level Security politikası — app bug'ı olsa bile DB reddeder
KATMAN 5  Test         Kiracılar arası erişim denemesi otomatik testi (her PR'da)
```

**F3.2 — Postgres RLS politikaları**

```sql
-- Her telemetri tablosu için aynı desen
ALTER TABLE telemetry_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_readings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_telemetry_readings ON telemetry_readings
  USING (company_id = current_setting('app.current_company_id', true)::text);

-- Tesis kısıtı — admin olmayan kullanıcılar için
CREATE POLICY facility_isolation_telemetry_readings ON telemetry_readings
  USING (
    current_setting('app.bypass_facility_check', true) = 'true'
    OR facility_id = ANY(string_to_array(current_setting('app.allowed_facility_ids', true), ','))
  );
```

Uygulama tarafında her istekte:
```typescript
await prisma.$executeRaw`SELECT set_config('app.current_company_id', ${companyId}, true)`;
await prisma.$executeRaw`SELECT set_config('app.allowed_facility_ids', ${facilityIds.join(',')}, true)`;
```

**F3.3 — TelemetryRepository — raw SQL'in tek kapısı**

```typescript
// backend/src/services/telemetry/TelemetryRepository.ts

/**
 * Telemetri zaman serisi verisine erişimin TEK yolu.
 * Partition/hypertable sorguları Prisma modelinden geçmediği için
 * bu sınıf izolasyonun tek sorumlusudur.
 *
 * KURAL: companyId ve facilityId opsiyonel parametre OLAMAZ.
 * KURAL: Bu dosyanın dışında `telemetry_readings` string'i geçemez (T-F3-01).
 */
export class TelemetryRepository {
  constructor(private readonly ctx: TenantContext) {}   // { companyId, facilityIds, isAdmin }

  async insertReadings(rows: CanonicalReading[]): Promise<InsertResult> {
    // Her satırın companyId'si ctx ile eşleşmeli — eşleşmeyen reddedilir
    const foreign = rows.filter(r => r.companyId !== this.ctx.companyId);
    if (foreign.length > 0) throw new TenantViolationError(foreign.length);
    // ... ON CONFLICT (ingest_id) DO NOTHING
  }

  async queryRange(params: {
    pointIds: string[];
    from: Date;
    to: Date;
    // companyId/facilityId parametre DEĞİL — ctx'ten gelir, atlanamaz
  }): Promise<TelemetryReading[]> { /* ... */ }
}
```

**F3.4 — Connector sırlarının saklanması**

`TelemetrySource.config` içinde **asla** şifre/anahtar tutulmaz. Sırlar için:

```prisma
// device_credentials tablosuna ek alan DEĞİL — ayrı, minimal tablo
model TelemetrySecret {
  id          String   @id @default(uuid())
  sourceId    String
  key         String   // "opcua.password", "aemp.apiKey", "mqtt.password"
  /// AES-256-GCM ile şifreli. Anahtar env'den (secretIsolation.ts deseni)
  cipherText  String
  iv          String
  authTag     String
  keyVersion  Int      @default(1)
  createdAt   DateTime @default(now())
  rotatedAt   DateTime?

  companyId   String
  company     Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
  facilityId  String

  @@unique([sourceId, key])
  @@index([companyId, facilityId])
  @@map("telemetry_secrets")
}
```

> **Not:** Bu 13. tablo — karmaşıklık bütçesini 1 aşıyor. Gerekçe: sırları `config` JSON'una koymak KC ihlali olurdu. Bütçe **13'e revize edildi** ve gerekçe kayda geçti.

Sırlar:
- API üzerinden **asla** okunmaz (yalnızca `hasSecret: true/false` döner)
- Log'lara **asla** yazılmaz — logger'da redaction listesi
- Rotasyon: `keyVersion` ile çift anahtar dönemi desteklenir

**F3.5 — RBAC rol matrisi (telemetri)**

| Yetenek | SUPER_ADMIN | ADMIN | MANAGER | TECHNICIAN | VIEWER | REQUESTER |
|---|---|---|---|---|---|---|
| Telemetri dashboard'u görme | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| Ham okuma verisi görme | ✅ | ✅ | ✅ | ✅ | ✅ (salt) | ❌ |
| Kaynak (source) ekleme/silme | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Cihaz kimliği üretme/iptal | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Ölçüm noktası oluşturma/düzenleme | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| AI eşleme önerisini onaylama | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Devreye alma doğrulaması yapma | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Alarm kuralı tanımlama/düzenleme | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| Alarm onaylama (acknowledge) | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Kalite raporu görme | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| Dead-letter kuyruğunu görme | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Sırları yönetme | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |

> **REQUESTER** telemetriyi hiç görmez — mevcut kural "REQUESTER maliyet ve teknisyen ataması göremez" ile tutarlı genişletme.
> **Non-admin kullanıcılar yalnızca ATANDIKLARI tesisin telemetrisini görür** (mevcut kural 9).

**F3.6 — Ingest kimlik doğrulama akışı**

```
1. Agent/istemci  →  POST /api/v1/telemetry/ingest
                     Authorization: Bearer nry_dev_<token>

2. Middleware     →  prefix ile DeviceCredential bul (index'li)
                  →  bcrypt.compare(token, tokenHash)
                  →  revokedAt/expiresAt kontrolü
                  →  ctx = { companyId, facilityId, sourceId }   ← TOKEN'DAN, payload'dan DEĞİL

3. Doğrulama      →  payload'daki her pointId'nin companyId+facilityId'si
                     ctx ile eşleşmeli. Eşleşmeyen → dead-letter (reason: AUTH_SCOPE)

4. Hız sınırı     →  Redis, credential başına dakikada N istek

5. Idempotency    →  Redis SET NX (ingestId) + Postgres ON CONFLICT DO NOTHING
```

> **Kritik:** `companyId`/`facilityId` **hiçbir zaman istek gövdesinden okunmaz.** Daima token'dan türetilir. TM-3'ün tek savunması budur.

**F3.7 — Denetim ve loglama**

Aşağıdaki olaylar mevcut `ActivityLog` tablosuna yazılır (yeni tablo gerekmez):

- Cihaz kimliği oluşturma / iptal / rotasyon
- Kaynak ekleme / silme / devre dışı bırakma
- AI eşleme önerisi kabul/red
- Alarm kuralı değişikliği
- Sır ekleme/rotasyon (değer **asla** loglanmaz)
- Kiracı ihlali denemesi (`TenantViolationError`) — **CRITICAL** seviye

#### Veritabanı değişiklikleri

| Migration | İçerik |
|---|---|
| `20260901000600_telemetry_secrets` | `telemetry_secrets` tablosu |
| `20260901000700_telemetry_rls` | 13 tablo için RLS politikaları |

#### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-F3-01` | Statik analiz | `telemetry_readings` string'i yalnızca `TelemetryRepository.ts`'de geçiyor | Başka dosyada 0 eşleşme |
| `T-F3-02` | Entegrasyon | RLS açık — yanlış `app.current_company_id` ile sorgu 0 satır döner | 0 satır |
| `T-F3-03` | Entegrasyon | A şirketinin token'ı ile B şirketinin pointId'sine yazma denemesi | 403 + dead-letter kaydı |
| `T-F3-04` | Entegrasyon | Tesis-A'ya atanmış kullanıcı Tesis-B telemetrisini sorgular | 0 satır / 403 |
| `T-F3-05` | Entegrasyon | pgvector tag eşleme sorgusu companyId filtresiz çalıştırılamaz | Test fail-safe |
| `T-F3-06` | Birim | `TelemetrySecret` değeri API yanıtında hiç görünmüyor | Yanıtta `cipherText` yok |
| `T-F3-07` | Birim | Logger sır alanlarını redakte ediyor | Log'da `***` |
| `T-F3-08` | Birim | RBAC matrisi — 6 rol × 12 yetenek = 72 kombinasyon | 72/72 doğru |
| `T-F3-09` | Entegrasyon | REQUESTER telemetri endpoint'lerine erişemiyor | Tümü 403 |
| `T-F3-10` | Entegrasyon | İptal edilmiş token reddediliyor | 401 |
| `T-F3-11` | Entegrasyon | Süresi dolmuş claim code eşleşmiyor | 400 |
| `T-F3-12` | Yük | 1000 req/s ingest altında izolasyon bozulmuyor | 0 çapraz sızıntı |
| `T-F3-13` | e2e (Playwright) | İki kiracı paralel oturumda birbirinin verisini görmüyor | UI'da 0 sızıntı |

#### Doğruluk kontrolü
İzolasyon ihlali = yanlış veri = doğruluk %0. TM-3 (token ile yanlış tesise yazma) doğrudan veri kirliliği yaratır; F3.6 bunu engeller.

#### Araştırma notları

> **🔬 R-06 — Mevcut RLS kullanımı var mı?**
> **Ajan:** `general-purpose` (Explore)
> **Soru:** Neryth'te şu an herhangi bir tabloda Postgres RLS kullanılıyor mu? `set_config` çağrısı var mı? Yoksa RLS'i devreye almak mevcut bağlantı havuzu (Prisma connection pooling) ile nasıl etkileşir — `set_config(..., true)` transaction-local, havuzdan gelen bağlantıda sızıntı riski var mı?
> **Çıktı:** Mevcut durum + Prisma + pgBouncer/pool ile RLS'in güvenli kullanım deseni.
> **Bloklar:** F3.2 — **YÜKSEK ÖNCELİK**, yanlış uygulanırsa RLS güvenlik yanılsaması yaratır

> **🔬 R-07 — secretIsolation.ts mevcut deseni ne yapıyor?**
> **Ajan:** `general-purpose` (Explore)
> **Soru:** `backend/src/config/secretIsolation.ts` dosyasını incele. Mevcut sır şifreleme/yönetim deseni nedir? `TelemetrySecret` bu deseni mi kullanmalı yoksa ayrı mı olmalı? Anahtar rotasyonu nasıl yapılıyor?
> **Çıktı:** Yeniden kullanım kararı + kod örneği.
> **Bloklar:** F3.4

> **🔬 R-08 — Cihaz token'ı için bcrypt vs HMAC**
> **Ajan:** `general-purpose`
> **Soru:** Cihaz token doğrulaması her ingest isteğinde yapılacak (potansiyel olarak saniyede yüzlerce). bcrypt CPU-yoğun. Alternatifler: (a) prefix index + bcrypt (mevcut ApiKey deseni), (b) HMAC-SHA256 + sabit zamanlı karşılaştırma, (c) kısa ömürlü JWT + uzun ömürlü refresh. Yüksek hacimde hangisi doğru? Sektörde IoT cihaz kimliği için standart ne?
> **Çıktı:** Öneri + benchmark verisi + güvenlik değerlendirmesi.
> **Bloklar:** F3.6, A3

#### Kabul kriterleri (DoD)
- [ ] 13 telemetri tablosunun tamamında RLS açık ve `FORCE` modda
- [ ] T-F3-01…T-F3-13 tamamı yeşil
- [ ] R-06 sonucu uygulandı (bağlantı havuzu + RLS güvenli deseni)
- [ ] A3 (`neryth-cybersec`) OWASP + OWASP LLM denetimi geçti
- [ ] A5 (`neryth-tester`) sıfır-tolerans kapısı geçti
- [ ] Penetrasyon senaryosu: çalınmış token ile çapraz tesis yazma denemesi başarısız

#### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| RLS + connection pooling yanlış kurulursa güvenlik yanılsaması | **Yüksek** | R-06 zorunlu ön araştırma; `SET LOCAL` transaction içinde kullanımı test edilir |
| bcrypt ingest hot path'te yavaşlatır | Orta | R-08; gerekirse doğrulanmış token'lar kısa TTL ile Redis'te cache'lenir |
| RLS mevcut sorguları bozar | Düşük | Yalnızca yeni tablolara uygulanır, mevcut tablolara dokunulmaz |

---

### F4 — Modül Yetkilendirme Sistemi (opt-in / ignore)

**Amaç:** Satın alınmamış veya seçilmemiş telemetri modülleri kullanıcı bazında tamamen görünmez ve erişilemez olsun.
**Ön koşul:** F3
**Donanım:** Yok
**Süre:** 4 gün
**Sorumlu ajan:** A2 (`neryth-fixer`) + A6 (`neryth-ux`) → gate A4

#### Tasarım

Üç seviyeli yetkilendirme — **hiçbiri yeni tablo gerektirmez**:

```
SEVİYE 1  Ticari yetki (ne satın alındı)     →  Company.features JSON  (MEVCUT ALAN)
SEVİYE 2  Sektör uygunluğu (mantıklı mı)     →  sectorPresets.ts       (MEVCUT DOSYA)
SEVİYE 3  Tesis aktivasyonu (kullanılıyor mu) →  TelemetrySource.isActive (F2 tablosu)
```

#### Adımlar

**F4.1 — Telemetri modül kataloğu**

```typescript
// backend/src/config/telemetryModules.ts

export type TelemetryModule =
  | 'TELEMETRY_DERIVED'        // A1 — türetilmiş zeka
  | 'TELEMETRY_VISION'         // A2 — OCR gösterge okuma
  | 'TELEMETRY_INGEST'         // A3 — REST/MQTT push
  | 'TELEMETRY_CONNECTOR'      // A4 — yazılım connector
  | 'TELEMETRY_OEM'            // A5 — OEM telematik
  | 'TELEMETRY_MARITIME'       // A6 — Signal K / NMEA
  | 'TELEMETRY_EDGE_DEVICE'    // B1 — donanım agent
  | 'TELEMETRY_PREDICTIVE';    // B5 — kestirimci katman

export interface TelemetryModuleDef {
  code: TelemetryModule;
  name: string;
  description: string;
  /// Bu modülün anlamlı olduğu sektörler; boş = tümü
  sectors: Sector[] | 'ALL';
  /// Bağımlı olduğu diğer modüller
  requires: TelemetryModule[];
  /// Donanım gerektiriyor mu (UI'da rozet)
  requiresHardware: boolean;
  /// Varsayılan olarak açık mı (yeni tenant'ta)
  defaultEnabled: boolean;
}

export const TELEMETRY_MODULES: Record<TelemetryModule, TelemetryModuleDef> = {
  TELEMETRY_DERIVED: {
    code: 'TELEMETRY_DERIVED',
    name: 'Türetilmiş Zeka',
    description: 'Mevcut bakım verinizden MTBF, arıza deseni ve kritiklik analizi. Entegrasyon gerekmez.',
    sectors: 'ALL',
    requires: [],
    requiresHardware: false,
    defaultEnabled: true,      // ← tek varsayılan açık modül
  },
  TELEMETRY_VISION: { /* ... */ requires: [], requiresHardware: false, defaultEnabled: false },
  TELEMETRY_INGEST: { /* ... */ requires: [], requiresHardware: false, defaultEnabled: false },
  TELEMETRY_CONNECTOR: { /* ... */ requires: ['TELEMETRY_INGEST'], requiresHardware: false, defaultEnabled: false },
  TELEMETRY_OEM: { /* ... */ sectors: ['CONSTRUCTION','AGRICULTURE','TRANSPORTATION'], requires: ['TELEMETRY_INGEST'], requiresHardware: false, defaultEnabled: false },
  TELEMETRY_MARITIME: { /* ... */ sectors: ['MARITIME'], requires: ['TELEMETRY_CONNECTOR'], requiresHardware: false, defaultEnabled: false },
  TELEMETRY_EDGE_DEVICE: { /* ... */ sectors: 'ALL', requires: ['TELEMETRY_CONNECTOR'], requiresHardware: true, defaultEnabled: false },
  TELEMETRY_PREDICTIVE: { /* ... */ sectors: 'ALL', requires: ['TELEMETRY_INGEST'], requiresHardware: false, defaultEnabled: false },
};
```

**F4.2 — Company.features JSON şeması**

```json
{
  "customDomain": true,
  "apiAccess": false,
  "telemetry": {
    "TELEMETRY_DERIVED": true,
    "TELEMETRY_VISION": true,
    "TELEMETRY_INGEST": true,
    "TELEMETRY_CONNECTOR": false,
    "TELEMETRY_OEM": false,
    "TELEMETRY_MARITIME": false,
    "TELEMETRY_EDGE_DEVICE": false,
    "TELEMETRY_PREDICTIVE": false
  }
}
```

> Mevcut `features` alanı kullanıldığı için **migration gerekmez**. Eksik anahtar = kapalı (fail-closed).

**F4.3 — Backend middleware**

```typescript
// backend/src/middleware/checkTelemetryModule.ts

/**
 * KC-8: Satın alınmamış modülün endpoint'i 403 döner.
 * Fail-closed: features JSON'unda anahtar yoksa KAPALI kabul edilir.
 */
export function checkTelemetryModule(module: TelemetryModule) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const def = TELEMETRY_MODULES[module];

    // 1) Ticari yetki
    const enabled = req.company?.features?.telemetry?.[module] === true;
    if (!enabled) {
      res.status(403).json({
        error: { code: 'MODULE_NOT_ENABLED',
                 message: `Telemetry module "${def.name}" is not enabled for this company.` },
      });
      return;
    }

    // 2) Bağımlılık kontrolü
    for (const dep of def.requires) {
      if (req.company?.features?.telemetry?.[dep] !== true) {
        res.status(403).json({
          error: { code: 'MODULE_DEPENDENCY_MISSING',
                   message: `Module "${def.name}" requires "${TELEMETRY_MODULES[dep].name}".` },
        });
        return;
      }
    }

    // 3) Sektör uygunluğu (tesis bağlamı varsa)
    if (def.sectors !== 'ALL' && req.facility &&
        !def.sectors.includes(req.facility.sector)) {
      res.status(403).json({
        error: { code: 'MODULE_SECTOR_MISMATCH',
                 message: `Module "${def.name}" is not applicable to sector ${req.facility.sector}.` },
      });
      return;
    }

    next();
  };
}
```

Middleware zinciri (mevcut zincire eklenerek):
```
rateLimiter → helmet → cors → authenticate → tenantResolver
→ facilityResolver → checkTelemetryModule → checkFacilityFeature → requireRole
→ validateInput → handler → auditLog
```

**F4.4 — Frontend hook ve koşullu render**

```typescript
// frontend/src/hooks/useTelemetryModules.ts

export function useTelemetryModules() {
  const { company } = useAuthStore();
  const { facility } = useFacilityStore();

  const isEnabled = useCallback((m: TelemetryModule): boolean => {
    const def = TELEMETRY_MODULES[m];
    if (company?.features?.telemetry?.[m] !== true) return false;
    if (def.requires.some(d => company?.features?.telemetry?.[d] !== true)) return false;
    if (def.sectors !== 'ALL' && facility && !def.sectors.includes(facility.sector)) return false;
    return true;
  }, [company, facility]);

  /// Hiçbir telemetri modülü açık değilse tüm telemetri navigasyonu gizlenir
  const anyEnabled = useMemo(
    () => (Object.keys(TELEMETRY_MODULES) as TelemetryModule[]).some(isEnabled),
    [isEnabled]
  );

  return { isEnabled, anyEnabled };
}
```

**UI kuralı — "ignore" davranışının kesin tanımı:**

| Durum | Navigasyon | Sayfa | Widget | API |
|---|---|---|---|---|
| Modül kapalı | **Görünmez** (disabled değil, hiç yok) | Route kayıtlı değil → 404 | Render edilmez | 403 |
| Modül açık, veri yok | Görünür | Boş durum (empty state) + kurulum CTA | "Henüz veri yok" | 200, boş dizi |
| Modül açık, sektör uyumsuz | **Görünmez** | 404 | Render edilmez | 403 |

> **Kritik UX kararı:** Kapalı modül **"Yükselt" pazarlama ekranı olarak gösterilmez.** Kullanıcı olmayan bir şeyi aramaz. Satış, ürün içi reklamla değil, ayrı bir "Yetenekler" sayfasından yapılır (yalnızca ADMIN görür).

**F4.5 — Platform admin (god-dashboard) tarafı**

> `god-dashboard/` **ajan-izole** bir ağaç (CLAUDE.md). Bu faz için gereken değişiklik ayrı bir görev olarak Kaan'a devredilir; Layer 0–2 ajanları bu ağaca dokunamaz.

Gerekli: tenant başına telemetri modüllerini açıp kapatan bir arayüz (`Company.features.telemetry` düzenleme).

#### Veritabanı değişiklikleri
**Yok.** Mevcut `Company.features` JSON alanı kullanılıyor.

#### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-F4-01` | Birim | `features` JSON'unda anahtar yoksa modül kapalı sayılır (fail-closed) | Kapalı |
| `T-F4-02` | Entegrasyon | Kapalı modülün her endpoint'i 403 döner | Tüm endpoint'ler |
| `T-F4-03` | Birim | Bağımlılık zinciri — CONNECTOR açık ama INGEST kapalıysa 403 | 403 |
| `T-F4-04` | Birim | Sektör uyumsuzluğu — MARITIME modülü MANUFACTURING tesiste 403 | 403 |
| `T-F4-05` | Bileşen (React) | Kapalı modülün navigasyon öğesi DOM'da yok | `queryByText` null |
| `T-F4-06` | e2e | Kapalı modülün route'una doğrudan gidince 404 | 404 sayfası |
| `T-F4-07` | Birim | Hiçbir modül açık değilse `anyEnabled === false`, telemetri menüsü yok | Menü yok |
| `T-F4-08` | Entegrasyon | Modül kapatılınca mevcut `TelemetrySource` veri toplamayı durdurur | `isActive` false'a çekilir, ingest 403 |
| `T-F4-09` | Entegrasyon | Modül kapatılınca **veri silinmez** (yeniden açılınca geri gelir) | Satır sayısı sabit |

#### Doğruluk kontrolü
Kapalı bir modülden veri akmaya devam ederse hem faturalandırma hem doğruluk raporu bozulur. `T-F4-08` bunu engeller.

#### Araştırma notları

> **🔬 R-09 — Company.features JSON'unun mevcut kullanımı**
> **Ajan:** `general-purpose` (Explore)
> **Soru:** `Company.features` alanını okuyan/yazan tüm kodu bul. Şu an hangi anahtarlar kullanılıyor? İç içe obje (`telemetry: {...}`) desteği var mı yoksa düz anahtar mı bekliyor? Frontend'de nasıl tüketiliyor? Tip güvenliği var mı?
> **Çıktı:** Mevcut anahtar listesi + iç içe obje eklemenin güvenli olup olmadığı.
> **Bloklar:** F4.2

> **🔬 R-10 — Route bazlı kod bölme (code splitting) ile modül gizleme**
> **Ajan:** `general-purpose`
> **Soru:** Vite + React Router'da, kapalı bir modülün JS bundle'ının hiç indirilmemesi nasıl sağlanır? Sadece route'u kaydetmemek yeterli mi, yoksa lazy import ile ayrı chunk'a almak mı gerekir? Bundle analizi ile kapalı modül kodunun sızmadığı nasıl doğrulanır?
> **Çıktı:** Uygulama deseni + doğrulama testi.
> **Bloklar:** F4.4, A8

#### Kabul kriterleri (DoD)
- [ ] 8 modül tanımlandı, bağımlılık grafiği döngüsüz
- [ ] `checkTelemetryModule` middleware zincirde doğru sırada
- [ ] T-F4-01…T-F4-09 tamamı yeşil
- [ ] Kapalı modülün JS chunk'ı bundle'da indirilmiyor (R-10)
- [ ] god-dashboard tarafı için görev Kaan'a devredildi
- [ ] A4 gate geçti

#### Riskler
| Risk | Azaltma |
|---|---|
| `features` JSON'u tip güvensiz — yazım hatası sessizce modülü kapatır | Zod şeması ile doğrulama + `T-F4-01` |
| Kapalı modülün kodu bundle'da sızar | R-10 + bundle analiz testi |

---

### F5 — Doğruluk Güvence Sistemi (DAS) — %99.5

**Amaç:** "Makine verilerini %99.5 doğrulukla okuma" iddiasını **ölçülebilir, denetlenebilir, otomatik raporlanan** bir SLO'ya dönüştür.
**Ön koşul:** F2
**Donanım:** Yok
**Süre:** 1 hafta (iskelet) + her fazda artımlı
**Sorumlu ajan:** A1 (tasarım) + A2 (uygulama) + A5 (`neryth-tester`, doğrulama)

> **Bu faz planın en önemli parçasıdır.** %99.5 hedefi tanımlanmadan ve ölçülmeden söylenirse pazarlama sloganıdır; tanımlanıp ölçülünce ürün özelliğidir.

#### F5.1 — %99.5'in kesin tanımı

Doğruluk **tek bir sayı değildir.** Üç boyutta ayrı ölçülür ve **en kötüsü** bileşik skoru belirler.

```
Bileşik Skor = min(Completeness, Correctness, Freshness)
SLO: Bileşik Skor ≥ 0.995  (nokta başına, günlük)
```

| Boyut | Tanım | Formül | Hedef |
|---|---|---|---|
| **Completeness** (Bütünlük) | Beklenen örneklerin kaçı alındı | `receivedSamples / expectedSamples` | ≥ 0.995 |
| **Correctness** (Doğruluk) | Alınan örneklerin kaçı doğru değeri taşıyor | `(receivedSamples − badSamples − failedReferenceChecks) / receivedSamples` | ≥ 0.995 |
| **Freshness** (Tazelik) | Örneklerin kaçı zamanında geldi | `samplesWithinFreshnessWindow / receivedSamples` | ≥ 0.995 |

**`expectedSamples` nasıl hesaplanır:**
```
expectedSamples = 86400 / MeasurementPoint.expectedIntervalSec
```
`expectedIntervalSec` null ise nokta **INSUFFICIENT** verdict alır — skorlanamaz, SLO'ya dahil edilmez ve UI'da "yapılandırılmamış" olarak işaretlenir.

**Correctness'ın "doğru değer" tanımı:** Bir örnek şu durumlarda **yanlış** sayılır:
1. `quality = BAD`
2. Plausibility ihlali (`plausibleMin`/`plausibleMax` dışı)
3. Rate-of-change ihlali (`maxRateOfChange` aşımı)
4. Frozen value (N ardışık örnek bit-bazında aynı — sensör donmuş)
5. Referans kontrolünde manuel okumadan **±%1** dışında sapma
6. `TOTAL_INCREASING` noktada açıklanamayan geri gidiş

#### F5.2 — Beş katmanlı doğruluk mimarisi

```
KATMAN 1  DEVREYE ALMA DOĞRULAMASI     Kurulumda kanıt — teknisyen fiziksel göstergeyi
          (Commissioning validation)    okur, sistemle karşılaştırır, imzalar.
                                        → MeasurementPoint.commissionedAt

KATMAN 2  SÜREKLİ MANTIKSALLIK          Her okumada otomatik: aralık, değişim hızı,
          (Plausibility)                donmuş değer, sayaç geri gidişi
                                        → quality alanına yazar

KATMAN 3  KALİTE BAYRAK YAYILIMI        BAD/UNCERTAIN veri sessizce iyi gibi
          (Quality propagation)         gösterilmez; dashboard, alarm, rollup ve
                                        kestirimci katman bayrağa saygı duyar

KATMAN 4  MUTABAKAT (Reconciliation)    Periyodik manuel spot okuma vs telemetri
                                        karşılaştırması. Sapma → drift alarmı
                                        → TelemetryQualityReport.referenceChecks

KATMAN 5  SKORLU RAPORLAMA              Günlük TelemetryQualityReport, nokta bazında.
                                        SLO altına düşerse otomatik iş emri.
```

#### F5.3 — Katman 1: Devreye alma doğrulaması

Bir ölçüm noktası **doğrulanmadan** üretime alınamaz. Akış:

```
1. Nokta oluşturuldu (manuel veya AI önerisiyle)
2. Sistem canlı ham + dönüştürülmüş değeri yan yana gösterir
3. Teknisyene sorulur: "Fiziksel göstergede ne yazıyor?"
4. Teknisyen değeri girer
5. Sistem karşılaştırır:
   |telemetri − manuel| / manuel ≤ %1  →  GEÇTİ
   aksi                                →  KALDI, öneri: "wordOrder veya scaling yanlış olabilir"
6. En az 3 farklı çalışma noktasında tekrarlanır (düşük/orta/yüksek)
7. Üçü de geçerse commissionedAt yazılır → nokta AKTİF
```

> **Bu adım atlanamaz.** `commissionedAt = null` olan nokta:
> - Dashboard'da "doğrulanmamış" rozetiyle gösterilir
> - Alarm üretmez
> - Kestirimci katmana veri vermez
> - SLO hesabına dahil edilmez

**Neden 3 nokta:** Tek noktada doğrulama, ölçek hatasını (`factor`) yakalayamaz — offset hatası ile ölçek hatası tek ölçümde ayırt edilemez. Üç nokta lineer dönüşümü tam belirler.

#### F5.4 — Katman 2: Sürekli mantıksallık kontrolleri

Her okumada, `canonicalize()` içinde, **depolamadan önce**:

```typescript
export function assessQuality(
  value: number,
  point: MeasurementPoint,
  prev: PreviousSample | null,
  timestamps: { source: Date; gateway: Date; server: Date }
): { quality: ReadingQuality; subStatus: string | null } {

  // 1) Aralık kontrolü
  if (point.plausibleMin != null && value < point.plausibleMin) return bad('OutOfRange');
  if (point.plausibleMax != null && value > point.plausibleMax) return bad('OutOfRange');

  // 2) Değişim hızı
  if (prev && point.maxRateOfChange != null) {
    const dt = (timestamps.source.getTime() - prev.timestamp.getTime()) / 1000;
    if (dt > 0 && Math.abs(value - prev.value) / dt > point.maxRateOfChange)
      return uncertain('RateOfChangeExceeded');
  }

  // 3) Donmuş değer — N ardışık bit-özdeş örnek
  if (prev && prev.identicalStreak >= FROZEN_THRESHOLD && value === prev.value)
    return uncertain('Frozen');

  // 4) Sayaç geri gidişi (TOTAL_INCREASING)
  if (point.valueKind === 'TOTAL_INCREASING' && prev && value < prev.value) {
    // Taşma mı gerçek geri gidiş mi?
    if (!isPlausibleCounterWrap(prev.value, value, point))
      return uncertain('CounterRegression');
  }

  // 5) Saat kayması
  const skewMs = Math.abs(+timestamps.gateway - +timestamps.source);
  if (skewMs > CLOCK_SKEW_LIMIT_MS) return uncertain('ClockSkew');

  return { quality: 'GOOD', subStatus: null };
}
```

> **Kural: veri asla atılmaz.** Şüpheli veri `UNCERTAIN`/`BAD` bayrağıyla **saklanır**. Silmek, sorunu gizlemektir; bayraklamak, sorunu ölçülebilir kılar.

#### F5.5 — Katman 3: Kalite bayrağı yayılımı

| Tüketici | `GOOD` | `UNCERTAIN` | `BAD` |
|---|---|---|---|
| Dashboard grafiği | Normal çizgi | Kesikli çizgi + uyarı ikonu | Boşluk (çizilmez) |
| Rollup ortalaması | Dahil | Dahil, `uncertainCount` artar | **Hariç**, `badCount` artar |
| Alarm değerlendirmesi | Değerlendirilir | Değerlendirilir ama alarm `SUPPRESSED` olur | Değerlendirilmez |
| Çalışma saati güncellemesi | Yazılır | Yazılmaz | Yazılmaz |
| Kestirimci katman (B5) | Eğitim + çıkarım | Yalnızca çıkarım, eğitime girmez | Hariç |
| Kalite raporu | `goodSamples` | `uncertainSamples` | `badSamples` |

#### F5.6 — Katman 4: Mutabakat (drift tespiti)

Teknisyen zaten sahada dolaşıyor. Bu turu bir doğrulama fırsatına çevir:

- Sistem periyodik olarak (varsayılan 30 gün) bir "spot okuma görevi" oluşturur
- Teknisyene mobilde: *"Pompa-3 soğutma suyu sıcaklığını göstergeden okuyup girin"*
- Sistem o andaki telemetri değeriyle karşılaştırır
- Sapma > %1 → `TelemetryQualityReport.referenceFailures` artar
- Sapma > %5 → nokta otomatik `commissionedAt = null` yapılır ve yeniden doğrulama istenir

Bu, **kalibrasyon kaymasını** (sensör yaşlanması, gevşemiş kelepçe, değişen proses) yakalayan tek mekanizmadır.

#### F5.7 — Katman 5: Skorlu raporlama ve otomatik müdahale

Günlük BullMQ job (`telemetry-quality-report`):

```
Her aktif MeasurementPoint için:
  1. Dünkü okumaları oku
  2. expectedSamples hesapla
  3. Üç boyutu hesapla
  4. compositeScore = min(...)
  5. verdict ata:
       ≥ 0.995            → PASS
       0.95 – 0.995       → DEGRADED
       < 0.95             → FAIL
       expectedIntervalSec null veya örnek < 10 → INSUFFICIENT
  6. TelemetryQualityReport satırı yaz
  7. Müdahale:
       DEGRADED  → dashboard uyarısı + günlük özet e-postasına ekle
       FAIL      → otomatik İŞ EMRİ ("Telemetri noktası doğrulaması gerekiyor")
                   + nokta alarm üretmeyi durdurur
       3 gün üst üste FAIL → kaynak (source) otomatik DISABLED
```

**Tesis seviyesi SLO göstergesi:**
```
Tesis Doğruluk Skoru = (PASS verdict alan nokta) / (INSUFFICIENT olmayan toplam nokta)
```
Bu sayı A8 dashboard'unun en üstünde gösterilir. Müşteriye verilen taahhüt budur.

#### F5.8 — Doğruluğu bozan bilinen 10 neden ve karşı önlem

| # | Neden | Katman | Karşı önlem |
|---|---|---|---|
| 1 | Modbus float32 kelime sırası yanlış (ABCD/BADC/CDAB/DCBA) | 1 | Devreye alma doğrulaması 4 sırayı da dener, eşleşeni önerir |
| 2 | int16 signed/unsigned karışıklığı | 1 | Negatif değer bekleniyorsa test sinyaliyle doğrulanır |
| 3 | Ölçek/offset hatası | 1 | 3 noktalı doğrulama lineer dönüşümü tam belirler |
| 4 | Birim uyumsuzluğu (kPa vs bar) | 1+2 | UCUM zorunlu; plausibleMin/Max birim hatasını yakalar |
| 5 | Bayat değer taze sanılıyor | 2 | Frozen detection + freshness boyutu |
| 6 | Saat kayması | 2 | Üç zaman damgası + ClockSkew bayrağı + NTP zorunluluğu |
| 7 | Örnek kaybı (ağ) | 5 | Completeness boyutu + store-and-forward |
| 8 | Çift yazım | 2 | `ingestId` tekilliği |
| 9 | Sayaç taşması yanlış yorumlanıyor | 2 | `isPlausibleCounterWrap` + CounterRegression bayrağı |
| 10 | Kalibrasyon kayması | 4 | Periyodik mutabakat görevi |

#### Veritabanı değişiklikleri
Yok — F2'de tanımlanan `TelemetryQualityReport` ve `MeasurementPoint` alanları kullanılır.

#### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-F5-01` | Birim | `assessQuality` — 10 bozulma senaryosunun her biri doğru bayrağı üretir | 10/10 |
| `T-F5-02` | Birim | Bileşik skor = min(üç boyut) | Formül doğru |
| `T-F5-03` | Birim | `expectedIntervalSec` null → INSUFFICIENT | Verdict doğru |
| `T-F5-04` | Birim | Sayaç taşması vs gerçek geri gidiş ayrımı | Her iki senaryo doğru |
| `T-F5-05` | Entegrasyon | 3 noktalı devreye alma — yanlış wordOrder reddedilir | Kalır + doğru öneri |
| `T-F5-06` | Entegrasyon | `commissionedAt = null` nokta alarm üretmiyor | 0 alarm |
| `T-F5-07` | Entegrasyon | `BAD` okuma rollup ortalamasına dahil edilmiyor | Ortalama etkilenmiyor |
| `T-F5-08` | Entegrasyon | Günlük rapor job'ı doğru verdict atıyor | 4 verdict senaryosu |
| `T-F5-09` | Entegrasyon | FAIL verdict otomatik iş emri açıyor | WO oluştu |
| `T-F5-10` | Entegrasyon | 3 gün üst üste FAIL → kaynak DISABLED | Durum değişti |
| `T-F5-11` | Simülasyon | **Sentetik veri seti** — bilinen doğru değerlere karşı 100k örnek | Ölçülen doğruluk ≥ %99.5 |
| `T-F5-12` | Simülasyon | Kasıtlı %2 hata enjekte edilmiş veri seti | Sistem FAIL raporluyor (yanlış PASS vermiyor) |
| `T-F5-13` | e2e | Devreye alma sihirbazı baştan sona | Nokta AKTİF |
| `T-F5-14` | Yük | 1M okuma/gün altında kalite hesabı zamanında bitiyor | < 10 dk |

> **`T-F5-11` ve `T-F5-12` planın en kritik testleridir.** Bunlar %99.5 iddiasının kanıtıdır. Bir "altın veri seti" (golden dataset) üretilir: bilinen gerçek değerlere sahip sentetik Modbus/OPC UA yanıtları + bilinerek bozulmuş varyantları. Sistem doğru olanı PASS, bozuk olanı FAIL raporlamalıdır.

#### Araştırma notları

> **🔬 R-11 — Sektörde telemetri doğruluk SLO'ları nasıl tanımlanıyor?**
> **Ajan:** `general-purpose`
> **Soru:** Endüstriyel historian ve IIoT platformları (PI System/AVEVA, Ignition, MachineMetrics, Augury) veri doğruluğunu nasıl tanımlıyor ve raporluyor? "Data quality score" için standart bir formül var mı? ISO/IEC 25012 (veri kalitesi modeli) veya ISA-95 içinde tanım var mı? Completeness/Correctness/Freshness ayrımı sektörde kabul görüyor mu?
> **Çıktı:** Sektör standardı formüller + Neryth'in tanımının savunulabilirliği.
> **Bloklar:** F5.1 — tanımın dışarıya karşı savunulabilir olması için

> **🔬 R-12 — Modbus kelime sırası otomatik tespiti mümkün mü?**
> **Ajan:** `general-purpose`
> **Soru:** Bir Modbus float32 register çiftinden, 4 olası kelime sırasını deneyip hangisinin "makul" değer ürettiğini otomatik seçen bir heuristic uygulanabilir mi? Mevcut açık kaynak araçlarda (Node-RED, Telegraf, modbus-serial) böyle bir özellik var mı? Yanlış tahmin riski nedir?
> **Çıktı:** Uygulanabilir algoritma + risk değerlendirmesi + insan onayı gerekli mi.
> **Bloklar:** F5.3, A4, A7

> **🔬 R-13 — Frozen value tespiti için doğru eşik**
> **Ajan:** `general-purpose`
> **Soru:** Kaç ardışık özdeş örnek "sensör donmuş" demektir? Bu, ölçüm sınıfına göre değişir (bir tank seviyesi saatlerce sabit kalabilir; bir titreşim sensörü kalamaz). Sınıf bazlı eşik tablosu için sektör pratiği nedir?
> **Çıktı:** `MeasurementClass` başına önerilen `FROZEN_THRESHOLD` tablosu.
> **Bloklar:** F5.4

> **🔬 R-14 — Altın veri seti (golden dataset) nasıl üretilir**
> **Ajan:** `general-purpose`
> **Soru:** `T-F5-11` için gerçekçi sentetik endüstriyel telemetri verisi üreten açık kaynak araç veya veri seti var mı? (NASA C-MAPSS, CWRU bearing dataset, MIMII gibi.) Modbus/OPC UA yanıtlarını simüle eden test sunucuları (ModbusPal, open62541 test server, `node-opcua` sample server) hangileri?
> **Çıktı:** Kullanılabilecek araç/veri seti listesi + test harness tasarımı.
> **Bloklar:** T-F5-11, T-F5-12

#### Kabul kriterleri (DoD)
- [ ] %99.5 tanımı üç boyutlu formülle yazılı ve A0 onaylı
- [ ] `assessQuality` 10 bozulma senaryosunu doğru bayraklıyor
- [ ] 3 noktalı devreye alma sihirbazı çalışıyor
- [ ] Günlük kalite raporu job'ı üretimde çalışıyor
- [ ] `T-F5-11` altın veri setinde ≥%99.5 ölçüldü
- [ ] `T-F5-12` bozuk veri setinde FAIL raporlandı (yanlış pozitif yok)
- [ ] A5 (`neryth-tester`) doğrulama raporu yayımlandı

#### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| %99.5 gerçekçi olmayan bir hedef çıkar | Orta | `T-F5-11` erken çalıştırılır; hedef gerçekçi değilse **hedef değil, mimari** düzeltilir; son çare olarak SLO ölçüm sınıfı bazında farklılaştırılır (belge güncellenir) |
| Devreye alma sihirbazı teknisyene ağır gelir | Orta | 3 nokta yerine 2 nokta + otomatik wordOrder denemesi (R-12); mobil UX A6'ya devredilir |
| Mutabakat görevleri alarm yorgunluğu yaratır | Düşük | 30 günde bir, mevcut bakım turuna gömülü |

---

# TRACK A — DONANIMSIZ (ÖNCELİK)

> **Track A kuralı:** Bu track'teki hiçbir faz, müşterinin yeni donanım satın almasını gerektirmez. Bir faz tasarımı sırasında "burada bir sensör lazım" noktasına gelinirse, o parça **Track B'ye taşınır** — Track A'da donanım varsayımı yapılmaz.

---

## A1 — Türetilmiş Zeka (Sıfır Entegrasyon)

**Amaç:** Neryth'in **zaten sahip olduğu** verilerden (iş emri, bakım kaydı, arıza geçmişi, stok hareketi) güvenilirlik zekâsı üret. Hiçbir entegrasyon, hiçbir sensör, hiçbir kurulum yok.
**Ön koşul:** F1–F5
**Donanım:** Yok
**Süre:** 2 hafta
**Sorumlu ajan:** A2 (`neryth-fixer`) + A1 (metrik tanımları) → gate A4

> **Neden bu faz ilk:** Her müşteride, kurulum günü, sıfır sürtünmeyle çalışır. Satış demosunda "sisteminizi bağlayalım" demeden değer gösterir. Ayrıca telemetri dashboard'unun (A8) boş durumda bile dolu görünmesini sağlar.

### Adımlar

**A1.1 — Güvenilirlik metrik motoru**

Hesaplanacak metrikler ve formülleri:

| Metrik | Formül | Kaynak tablolar | Yenileme |
|---|---|---|---|
| **MTBF** (Arızalar arası ortalama süre) | `Σ(çalışma süresi) / arıza sayısı` | `WorkOrder` (type=CORRECTIVE), `Part` | Günlük |
| **MTTR** (Ortalama onarım süresi) | `Σ(kapanma − başlama) / arıza sayısı` | `WorkOrder`, `TimeEntry` | Günlük |
| **Arıza yoğunluğu** | Son 90 gün arıza sayısı / parça | `WorkOrder` | Günlük |
| **PM uyum oranı** | `zamanında tamamlanan PM / planlanan PM` | `WorkOrder` (type=PREVENTIVE) | Günlük |
| **Geciken PM oranı** | `nextMaintenanceDate < now olan parça / toplam` | `Part` | Saatlik |
| **Bad actor skoru** | `arıza sayısı × ort. onarım maliyeti × kritiklik ağırlığı` | `WorkOrder`, `WorkOrderMaterialLine`, `Part.criticality` | Günlük |
| **Tekrarlayan arıza** | Aynı parçada 90 günde ≥3 aynı tip WO | `WorkOrder` | Günlük |
| **İş emri yaşlanması** | Açık WO'ların yaş dağılımı (p50, p90) | `WorkOrder` | Saatlik |
| **SLA ihlal oranı** | `ihlal edilen / toplam SLA'lı WO` | `WorkOrderSLA` | Saatlik |
| **Yedek parça tüketim hızı** | Son 90 gün çıkış / gün | `StockMovement` | Günlük |
| **Stok tükenme tahmini** | `mevcut stok / tüketim hızı` | `InventoryItem`, `StockMovement` | Günlük |
| **Çalışma saati sapması** | Manuel okuma aralıklarındaki tutarsızlık | `RunningHoursLog` | Günlük |

**A1.2 — Pareto / Bad Actor analizi**

```
Duruş süresinin %80'ini üreten parçaları bul (Pareto ilkesi).
Çıktı: sıralı liste + kümülatif yüzde eğrisi.
Aksiyon önerisi: "Bu 6 parça toplam duruşun %78'ini üretiyor — kök neden analizi önerilir."
```

**A1.3 — Tekrarlayan arıza deseni tespiti**

```
Aynı Part + aynı MaintenanceType kombinasyonu son 90 günde ≥3 kez
→ "Tekrarlayan arıza" bayrağı
→ Öneri: "Bu bir semptom tedavisi olabilir. Kök neden analizi (RCA) iş emri açılsın mı?"
```

**A1.4 — ISO 14224 arıza modu sözlüğü (opsiyonel zenginleştirme)**

Mevcut `MaintenanceType` kayıtlarını ISO 14224 arıza modlarıyla eşleyen bir referans tablosu (kod içi sabit, veritabanı değil). Bu, ileride sektörler arası karşılaştırma sağlar.

**A1.5 — Depolama stratejisi**

Metrikler **hesaplanıp saklanır**, her istekte yeniden hesaplanmaz:

```
TelemetrySource(kind = DERIVED, protocol = INTERNAL_DERIVED) — tesis başına 1 kayıt, otomatik oluşur
  └── MeasurementPoint(measurementClass = OTHER, canonicalName = "reliability.mtbf.<partId>")
        └── TelemetryReadingRollup(bucketSize = "1d")
```

> **Zarif çözüm:** Türetilmiş metrikler de aynı `MeasurementPoint`/`Rollup` yapısını kullanır. Böylece A8 dashboard'u tek bir veri modeliyle hem türetilmiş hem gerçek telemetriyi gösterir — ikinci bir görselleştirme yolu yazılmaz.

**A1.6 — BullMQ job zamanlaması**

```typescript
// backend/src/jobs/telemetry/derivedMetrics.job.ts
// Günlük: 03:00 UTC (düşük yük saati)
// Saatlik: her saat :05
// Tesis bazında paralel, kiracı bazında sıralı (DB yükü kontrolü)
```

### Veritabanı değişiklikleri
Yok — F2'de tanımlanan tablolar kullanılır. Yalnızca seed: her tesis için bir `TelemetrySource(kind=DERIVED)` kaydı oluşturan idempotent migration script'i.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A1-01` | Birim | MTBF formülü — bilinen veri setinde elle hesaplanan değerle eşleşir | Tam eşleşme |
| `T-A1-02` | Birim | MTTR — açık WO'lar hesaba dahil edilmiyor | Yalnızca kapalı WO |
| `T-A1-03` | Birim | Pareto — %80 eşiği doğru kesiliyor | Kümülatif doğru |
| `T-A1-04` | Birim | Tekrarlayan arıza — 90 gün penceresi kayan pencere olarak doğru | Sınır durumları |
| `T-A1-05` | Birim | Sıfıra bölme — arıza sayısı 0 olan parça MTBF = null (Infinity değil) | null |
| `T-A1-06` | Entegrasyon | Job tüm tesisler için çalışıyor, kiracı izolasyonu bozulmuyor | 0 çapraz |
| `T-A1-07` | Entegrasyon | Yeni tesis oluşunca DERIVED source otomatik oluşuyor | 1 kayıt |
| `T-A1-08` | Performans | 500 parça × 10 metrik hesabı | < 30 sn |
| `T-A1-09` | Entegrasyon | Modül kapalıysa job çalışmıyor | 0 satır |
| `T-A1-10` | e2e | Dashboard'da MTBF ve bad actor listesi görünüyor | Görsel doğrulama |

### Doğruluk kontrolü
Türetilmiş metrikler için doğruluk = **formül doğruluğu**, sensör doğruluğu değil. `T-A1-01…05` elle hesaplanmış referans veri setiyle karşılaştırır. Bu noktalar DAS'ta `expectedIntervalSec = 86400` ile takip edilir (günde 1 örnek beklenir).

### Araştırma notları

> **🔬 R-15 — MTBF hesabında "çalışma süresi" nasıl tanımlanmalı?**
> **Ajan:** `general-purpose`
> **Soru:** CMMS'te sensör verisi yokken MTBF nasıl hesaplanır? Takvim süresi mi, tahmini çalışma süresi mi, `RunningHoursLog` verisi mi? ISO 14224 ve SMRP (Society for Maintenance & Reliability Professionals) standart tanımları neler? Rakipler (Fiix, Limble, Maximo) hangi tanımı kullanıyor?
> **Çıktı:** Savunulabilir formül + varsayımların açık listesi (UI'da gösterilecek).
> **Bloklar:** A1.1 — yanlış formül tüm güvenilirlik modülünü değersizleştirir

> **🔬 R-16 — Bad actor skorlama ağırlıkları**
> **Ajan:** `general-purpose`
> **Soru:** Arıza sıklığı × maliyet × kritiklik formülünde ağırlıklar nasıl belirlenmeli? Sektörde standart bir "criticality-weighted failure score" var mı? RCM (Reliability Centered Maintenance) literatüründe karşılığı?
> **Çıktı:** Ağırlık önerisi + kullanıcının ayarlayabileceği parametreler.

### Kabul kriterleri (DoD)
- [ ] 12 metrik hesaplanıyor ve saklanıyor
- [ ] `T-A1-01…10` tamamı yeşil
- [ ] R-15 sonucu uygulandı; varsayımlar UI'da "Bu nasıl hesaplanıyor?" bağlantısıyla açıklanıyor
- [ ] Boş veri (yeni tenant) durumunda job hata vermiyor
- [ ] A4 gate geçti

### Riskler
| Risk | Azaltma |
|---|---|
| Az veriyle anlamsız metrik (yeni müşteri) | Minimum örnek eşiği: <5 arıza varsa "yeterli veri yok" gösterilir, sayı gösterilmez |
| Yanlış MTBF tanımı güveni zedeler | R-15 + UI'da formül şeffaflığı |

---

## A2 — Görüntü/OCR ile Gösterge Okuma

**Amaç:** Teknisyenin telefonuyla çektiği gösterge fotoğrafından değeri otomatik oku. Manuel giriş hatasını ve süresini ortadan kaldır.
**Ön koşul:** F1–F5, A1
**Donanım:** Yok (teknisyenin mevcut telefonu)
**Süre:** 2 hafta
**Sorumlu ajan:** A7 (`neryth-ai`) + A6 (`neryth-ux`) → gate A4 + A3

> **Bu, Neryth'in asıl problemini doğrudan vuran fazdır.** Müşteri Excel'den kurtulmak için geldi; bu faz manuel girişi tamamen kaldırmasa da hatasını ve süresini büyük ölçüde azaltır.

### Adımlar

**A2.1 — Desteklenen gösterge tipleri**

| Tip | Örnek | Zorluk | Faz |
|---|---|---|---|
| Dijital LCD/LED ekran | Jeneratör paneli, enerji sayacı | Düşük | A2 v1 |
| Mekanik sayaç (odometre tarzı) | Çalışma saati sayacı | Düşük-Orta | A2 v1 |
| Analog kadran (tek ibre) | Manometre, termometre | Orta | A2 v1 |
| Analog kadran (çift ibre) | Bazı basınç göstergeleri | Yüksek | A2 v2 (ertelenebilir) |
| Seviye camı | Yağ/su seviye göstergesi | Yüksek | A2 v2 |

**A2.2 — Okuma akışı**

```
1. Teknisyen mobilde: Parça → "Okuma ekle" → Kamera
2. Fotoğraf çekilir (mevcut Photo altyapısı kullanılır)
3. Backend: OpenAI vision → yapılandırılmış çıktı
   { value: 78.4, unit: "Cel", confidence: 0.93, gaugeType: "ANALOG_DIAL",
     boundingBox: {...}, warnings: ["glare_detected"] }
4. UI: okunan değeri BÜYÜK gösterir + fotoğrafın üzerinde işaretler
5. Teknisyen ONAYLAR veya DÜZELTİR   ← KC-5 deseninin aynısı: otomatik kabul YOK
6. Onaylanan değer TelemetryReading olarak yazılır (kind=VISION_OCR)
   + geriye uyum için SensorReading (source=TELEMETRY) da yazılır
```

**A2.3 — Doğruluk mekanizmaları**

| Mekanizma | Nasıl |
|---|---|
| **Güven eşiği** | `confidence < 0.85` → değer önerilmez, manuel giriş istenir |
| **Aralık kontrolü** | Okunan değer `plausibleMin/Max` dışındaysa uyarı + onay zorunlu |
| **Önceki okumayla karşılaştırma** | Ani sıçrama varsa "Emin misiniz? Önceki okuma 76.2 idi" |
| **Sayaç monotonluğu** | `TOTAL_INCREASING` noktada azalma → uyarı |
| **Fotoğraf saklanır** | Denetim izi — değer sorgulanırsa fotoğrafa dönülür |
| **Düzeltme geri beslemesi** | Teknisyen düzeltirse, düzeltme kaydedilir → model prompt'u iyileştirme verisi |

**A2.4 — Maliyet kontrolü**

- Fotoğraf çözünürlüğü istemcide düşürülür (gösterge bölgesi kırpılır)
- Mevcut `AiCostLog` ve `AiUsageQuota` tabloları kullanılır — yeni tablo yok
- Kiracı bazında aylık OCR kotası; aşılırsa manuel girişe düşer (özellik kapanmaz, sadece OCR devre dışı)

**A2.5 — Offline çalışma**

Gemide/sahada internet olmayabilir:
- Fotoğraf ve manuel değer yerel kuyruğa alınır
- Bağlantı gelince yüklenir, OCR o zaman çalışır
- Teknisyen zaten değeri elle girmişse OCR yalnızca **doğrulama** amaçlı çalışır

### Veritabanı değişiklikleri
Yok — mevcut `Photo` tablosu + F2 telemetri tabloları.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A2-01` | Birim | Güven < 0.85 → değer önerilmiyor | Öneri yok |
| `T-A2-02` | Birim | Aralık dışı değer → uyarı bayrağı | Uyarı var |
| `T-A2-03` | Birim | Sayaç azalması → uyarı | Uyarı var |
| `T-A2-04` | Entegrasyon | Onaylanmadan veri yazılmıyor | 0 satır |
| `T-A2-05` | Entegrasyon | Kota aşımında manuel girişe düşüyor, hata vermiyor | Akış devam ediyor |
| `T-A2-06` | **Doğruluk** | **50 gerçek gösterge fotoğrafından oluşan test seti** | ≥ %95 doğru okuma (±%1) |
| `T-A2-07` | Doğruluk | Zorlu koşullar seti (parlama, açı, kir, düşük ışık) | ≥ %85 veya güven düşük işaretli |
| `T-A2-08` | Entegrasyon | Offline kuyruk — bağlantı gelince işleniyor | Tüm kayıtlar işlendi |
| `T-A2-09` | Güvenlik | Fotoğraf başka kiracı tarafından erişilemiyor | 403 |
| `T-A2-10` | e2e (mobil) | Baştan sona okuma akışı | Değer kaydedildi |

> **`T-A2-06` kritik:** Gerçek saha fotoğrafından oluşan bir test seti oluşturulmalı. Pilot müşteriden 50+ gösterge fotoğrafı toplanır, gerçek değerleri elle etiketlenir, regresyon testi olarak repoya konur.

### Doğruluk kontrolü
OCR için hedef **%95** (±%1 tolerans), %99.5 değil. Gerekçe: OCR insan onayından geçiyor, ham telemetri geçmiyor. DAS'ta VISION_OCR kaynaklı noktalar ayrı bir SLO sınıfında raporlanır ve tesis skoruna **%95 eşiğiyle** dahil edilir.

> **Bu, planın tek yerinde %99.5'ten sapılan noktadır ve gerekçesi açıkça yazılmıştır:** insan onayı zincirde olduğu için sistem doğruluğu değil, öneri doğruluğu ölçülür.

### Araştırma notları

> **🔬 R-17 — Analog kadran okumada vision modeli performansı**
> **Ajan:** `general-purpose`
> **Soru:** GPT-4o / GPT-4o-mini analog manometre/termometre ibresini okuyabiliyor mu? Hangi prompt stratejisi en iyi sonuç veriyor (doğrudan sor / önce kadran aralığını sor / bounding box iste)? Alternatif: özel eğitilmiş küçük model (YOLO + ibre açısı geometrisi) mı daha doğru? Açık kaynak "analog gauge reading" projeleri neler?
> **Çıktı:** Model seçimi + prompt şablonu + beklenen doğruluk aralığı + maliyet/okuma.
> **Bloklar:** A2.1 — **YÜKSEK ÖNCELİK**, bu fazın uygulanabilirliğini belirler

> **🔬 R-18 — 7-segment / LCD ekran OCR'ı**
> **Ajan:** `general-purpose`
> **Soru:** Dijital ekranlar için vision LLM mi, klasik OCR (Tesseract + 7-segment eğitimi) mi, yoksa özel kütüphane mi (ssocr) daha doğru ve ucuz? Maliyet karşılaştırması.
> **Çıktı:** Öneri + hibrit strateji (basit ekranlar klasik OCR, karmaşık olanlar LLM).

> **🔬 R-19 — Mobil kamera ön işleme**
> **Ajan:** `general-purpose`
> **Soru:** İstemci tarafında (React Native / PWA) perspektif düzeltme, parlama azaltma, otomatik kırpma yapılabilir mi? OpenCV.js veya benzeri kütüphanelerle mobilde makul performans alınır mı? Bu ön işleme OCR doğruluğunu ne kadar artırır?
> **Çıktı:** Ön işleme hattı önerisi + performans beklentisi.

### Kabul kriterleri (DoD)
- [ ] Dijital ekran, mekanik sayaç ve tek ibreli analog kadran destekleniyor
- [ ] 50 fotoğraflık gerçek test setinde ≥%95 doğruluk
- [ ] İnsan onayı olmadan hiçbir değer yazılmıyor
- [ ] Kota aşımında akış bozulmuyor
- [ ] Offline kuyruk çalışıyor
- [ ] A3 (`neryth-cybersec`) OWASP LLM denetimi geçti (prompt injection, fotoğraf üzerinden veri sızıntısı)
- [ ] A4 gate geçti

### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| Analog kadran doğruluğu yetersiz çıkar | **Orta-Yüksek** | R-17 erken yapılır; yetersizse A2 v1 kapsamı yalnızca dijital ekran + mekanik sayaçla sınırlanır (bunlar zaten daha yaygın) |
| OCR maliyeti kontrolsüz büyür | Düşük | Kota + istemci tarafı kırpma + hibrit strateji (R-18) |
| Prompt injection (fotoğrafa yazı yazarak) | Düşük | Yapılandırılmış çıktı zorunlu, serbest metin yorumlanmaz |

---

## A3 — Ingest Sözleşmesi (REST + MQTT)

**Amaç:** Müşterinin **mevcut** SCADA/Ignition/historian/PLC ağının Neryth'e veri itebileceği açık, belgelenmiş bir sözleşme yayımla. Neryth tarafında hiçbir sürücü yazılmaz.
**Ön koşul:** F1–F5
**Donanım:** Yok
**Süre:** 2.5 hafta
**Sorumlu ajan:** A2 (`neryth-fixer`) + A3 (`neryth-cybersec`) → gate A4 + A5

> **Bu, Track A'nın omurgasıdır.** A4, A5, A6 ve tüm Track B fazları bu sözleşmenin **istemcisidir**. Bu yüzden edge agent'tan (A4) önce gelir — aksi hâlde agent'a özel, genelleşmeyen bir API tasarlanır.

### Adımlar

**A3.1 — REST ingest endpoint'i**

```
POST /api/v1/telemetry/ingest
Authorization: Bearer nry_dev_<token>
Content-Type: application/json
```

```jsonc
{
  "schemaVersion": "1.0",
  "gatewayTimestamp": "2026-08-10T10:15:03.400Z",
  "samples": [
    {
      "point": "engine.coolant.temperature",   // canonicalName VEYA
      "pointId": "uuid",                        // doğrudan id (öncelikli)
      "alias": 1042,                            // VEYA kompakt alias
      "t": "2026-08-10T10:15:03.201Z",          // sourceTimestamp
      "v": 78.4,                                // sayısal değer
      "q": "GOOD",                              // opsiyonel, varsayılan GOOD
      "h": false                                // isHistorical, varsayılan false
    }
  ]
}
```

**Yanıt:**
```jsonc
{
  "accepted": 148,
  "duplicates": 2,
  "rejected": [
    { "index": 12, "reason": "UNKNOWN_POINT", "detail": "engine.oil.temp" }
  ],
  "nextBackoffMs": 0
}
```

**Kurallar:**
- Batch başına en fazla **5.000** örnek
- Kısmi başarı desteklenir — bir hatalı örnek tüm batch'i düşürmez
- Reddedilenler dead-letter'a yazılır, **sessizce kaybolmaz**
- `companyId`/`facilityId` **istekte yok** — token'dan gelir (F3.6)

**A3.2 — MQTT ingest**

```
Broker:  mqtts://ingest.neryth.io:8883
Kimlik:  username = credential prefix, password = token
Topic:   neryth/v1/{companyId}/{facilityId}/{sourceId}/data
QoS:     1 (en az bir kez) — Sparkplug'ın QoS 0 sorunundan kaçınmak için
Payload: REST ile aynı JSON şeması
LWT:     neryth/v1/.../status  →  {"status":"offline"}
```

> **Sparkplug B uyumluluğu:** Ayrı bir topic ağacı (`spBv1.0/#`) dinlenir ve protobuf çözülür. Sparkplug konuşan müşteri hiçbir şey değiştirmeden bağlanabilir. Ama **Neryth'in kendi istemcileri (A4, A6, B1) düz JSON + QoS 1 kullanır.**

**A3.3 — Nokta otomatik oluşturma (auto-provisioning)**

Müşteri her noktayı elle tanımlamak zorunda kalmamalı:

```
Bilinmeyen canonicalName geldiğinde:
  Kaynak ayarı "autoCreatePoints" açıksa:
    → MeasurementPoint TASLAK olarak oluşturulur
      (isActive = false, commissionedAt = null)
    → Kullanıcıya bildirim: "3 yeni ölçüm noktası bulundu, incelemeniz gerekiyor"
    → Veri kabul edilir ve saklanır ama alarm/dashboard'a girmez
  Kapalıysa:
    → dead-letter (reason: UNKNOWN_POINT)
```

> Bu, "müşteri en az uğraşsın" ilkesinin doğrudan uygulaması: bağlan, veri gönder, sistem noktaları keşfetsin, sen sadece onayla.

**A3.4 — Şema doğrulama ve sürümleme**

- Zod ile katı doğrulama; bilinmeyen alan → reddedilir (fail-closed)
- `schemaVersion` zorunlu; geriye uyum kuralı: **yalnızca opsiyonel alan eklenir**, alan silinmez/anlamı değişmez
- Şema JSON Schema olarak yayımlanır: `GET /api/v1/telemetry/schema`

**A3.5 — Hız sınırlama ve geri basınç**

| Katman | Sınır | Aşımda |
|---|---|---|
| Credential başına | 600 istek/dk (yapılandırılabilir) | 429 + `Retry-After` |
| Kiracı başına | Plan bazlı (basic/pro/enterprise) | 429 |
| Global | Sunucu kapasitesi | 503 + `nextBackoffMs` |

İstemcilere `nextBackoffMs` alanıyla **açık geri basınç sinyali** verilir — istemci kör retry yapmaz.

**A3.6 — Kuyruk ve yazma hattı**

```
HTTP/MQTT alım
  → Zod doğrulama (senkron, hızlı reddet)
  → Redis SET NX ingestId (dedup, 24 saat TTL)
  → BullMQ kuyruk (telemetry-ingest)
      → toplu yazma (batch INSERT ... ON CONFLICT DO NOTHING)
      → assessQuality() (F5.4)
      → rollup güncelleme tetikleyici
      → alarm değerlendirme tetikleyici
```

**A3.7 — Genel dokümantasyon**

`docs/integration/TELEMETRY_INGEST_CONTRACT.md` — müşteri entegratörünün okuyacağı doküman:
- Kimlik alma adımları
- REST ve MQTT örnekleri (curl, Python, Node, Ignition script)
- Şema referansı
- Hata kodları
- Hız sınırları
- Store-and-forward önerileri

### Veritabanı değişiklikleri
Yok — F2 tabloları. Yalnızca partition yönetimi cron'u devreye alınır.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A3-01` | Birim | Zod şeması — geçersiz payload reddediliyor | 400 |
| `T-A3-02` | Birim | Bilinmeyen alan reddediliyor (fail-closed) | 400 |
| `T-A3-03` | Entegrasyon | Kısmi başarı — 1 hatalı örnek diğerlerini düşürmüyor | 149 kabul, 1 red |
| `T-A3-04` | Entegrasyon | Reddedilen örnek dead-letter'a yazılıyor | 1 kayıt |
| `T-A3-05` | Entegrasyon | Aynı `ingestId` ikinci kez yazılmıyor | duplicates: 1 |
| `T-A3-06` | Entegrasyon | Token'daki facilityId ile payload uyumsuzluğu reddediliyor | 403 + dead-letter |
| `T-A3-07` | Entegrasyon | Auto-provisioning taslak nokta oluşturuyor, aktif etmiyor | isActive=false |
| `T-A3-08` | Entegrasyon | MQTT QoS 1 — bağlantı kopunca mesaj kaybolmuyor | Tüm mesajlar |
| `T-A3-09` | Entegrasyon | Sparkplug B protobuf payload'ı doğru çözülüyor | Değerler eşleşiyor |
| `T-A3-10` | Entegrasyon | Hız sınırı aşımında 429 + Retry-After | Başlık var |
| `T-A3-11` | **Yük (k6)** | **1.000 örnek/sn, 10 dakika sürekli** | p95 < 200ms, 0 kayıp |
| `T-A3-12` | Yük | 50 eşzamanlı kaynak, her biri 20 örnek/sn | 0 çapraz sızıntı |
| `T-A3-13` | Dayanıklılık | Ingest sırasında DB yeniden başlar | Kuyruk tutuyor, veri kaybı yok |
| `T-A3-14` | **Doğruluk** | Gönderilen 100.000 örnek = saklanan 100.000 örnek | **%100 completeness** |
| `T-A3-15` | Doğruluk | Sıra dışı gelen örnekler doğru sıralanıyor | Sorgu sırası doğru |
| `T-A3-16` | Güvenlik | İptal edilmiş token 401 | 401 |

> **`T-A3-14` DAS'ın temel taşıdır:** ingest katmanı %100 completeness sağlamalıdır. %99.5 bütçesi ağ ve cihaz kaybı içindir; Neryth'in kendi hattında kayıp **kabul edilemez**.

### Doğruluk kontrolü
Bu faz completeness boyutunun **Neryth tarafındaki** garantisini kurar: alınan her geçerli örnek saklanır, hiçbiri sessizce düşmez. Reddedilenler dead-letter'da sayılır ve rapora yansır.

### Araştırma notları

> **🔬 R-20 — MQTT broker seçimi ve dağıtımı**
> **Ajan:** `general-purpose`
> **Soru:** Mosquitto'yu mevcut Docker Compose / Caddy altyapısına nasıl entegre ederiz? TLS sertifikası Caddy'den mi alınır? Kimlik doğrulaması için Mosquitto'nun hangi auth eklentisi kullanılmalı (mosquitto-go-auth, HTTP backend)? Neryth'in `DeviceCredential` tablosuna karşı doğrulama nasıl yapılır? Alternatif: MQTT'yi tamamen atlayıp yalnızca REST + WebSocket ile başlamak mantıklı mı?
> **Çıktı:** Broker dağıtım mimarisi + auth entegrasyonu + "MQTT gerçekten v1'de gerekli mi" değerlendirmesi.
> **Bloklar:** A3.2 — **YÜKSEK ÖNCELİK**

> **🔬 R-21 — Sparkplug B protobuf çözümü Node'da**
> **Ajan:** `general-purpose`
> **Soru:** Node.js'te Sparkplug B payload'ı çözen olgun kütüphane var mı (`sparkplug-payload` npm)? Bakımı sürüyor mu? Birth/death/rebirth durum makinesini biz mi yönetmeliyiz? Alias çözümü nasıl yapılır (NBIRTH'te gelen alias tablosu saklanmalı)?
> **Çıktı:** Kütüphane önerisi + durum makinesi tasarımı + saklama gereksinimi.
> **Bloklar:** A3.2

> **🔬 R-22 — Ignition/SCADA tarafından Neryth'e veri itme örnekleri**
> **Ajan:** `general-purpose`
> **Soru:** Ignition'da (Inductive Automation) bir Gateway script'i ile harici REST API'ye periyodik veri gönderme nasıl yapılır? MQTT Transmission modülü ile harici broker'a bağlanma adımları? WinCC, Wonderware, FactoryTalk için karşılıkları? Bu adımları müşteri entegratörü için dokümana koyacağız.
> **Çıktı:** Platform başına adım adım entegrasyon tarifi (dokümantasyona doğrudan girecek).
> **Bloklar:** A3.7

> **🔬 R-23 — BullMQ ile yüksek hacimli batch yazma deseni**
> **Ajan:** `general-purpose`
> **Soru:** BullMQ ile saniyede 1000+ örnek işlemek için doğru desen nedir? Her örnek bir job mı, batch mi? Job başına 5000 örnek makul mü? Redis bellek kullanımı? `bulkCreate` vs raw `COPY` performans farkı Postgres'te?
> **Çıktı:** Kuyruk tasarımı + benchmark hedefleri.
> **Bloklar:** A3.6, T-A3-11

### Kabul kriterleri (DoD)
- [ ] REST ve MQTT ingest çalışıyor
- [ ] Sparkplug B giriş adaptörü çalışıyor
- [ ] Auto-provisioning taslak nokta üretiyor
- [ ] Dead-letter kuyruğu ve UI'ı çalışıyor
- [ ] `T-A3-01…16` tamamı yeşil
- [ ] `T-A3-11` k6 yük testi geçti (1000 örnek/sn, p95 < 200ms)
- [ ] `T-A3-14` %100 completeness kanıtlandı
- [ ] Genel entegrasyon dokümanı yayımlandı
- [ ] A3 güvenlik denetimi + A5 production gate geçti

### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| MQTT broker operasyonel yük getirir | Orta | R-20 — v1'de yalnızca REST ile başlanabilir; MQTT A4 ile birlikte gelir |
| 1000 örnek/sn hedefine ulaşılamaz | Düşük | R-23 + `COPY` tabanlı toplu yazma; hedef gerçekçi (CMMS hacimleri düşük) |
| Sparkplug durum makinesi karmaşıklığı | Orta | v1'de yalnızca DDATA/NDATA işlenir; birth/death sonraki iterasyona bırakılır |

---

## A4 — Yazılım Connector (Mevcut Ağdaki Cihazlar)

**Amaç:** Müşterinin **mevcut** bir bilgisayarında çalışan, ağdaki cihazlardan (PLC, enerji sayacı, sürücü) veri okuyup A3 sözleşmesine ileten bir yazılım agent'ı.
**Ön koşul:** A3
**Donanım:** Yok — müşterinin mevcut Windows/Linux PC'si veya sunucusu
**Süre:** 4 hafta
**Sorumlu ajan:** A2 (`neryth-fixer`) + A3 (`neryth-cybersec`) → gate A4 + A5

> **Track sınırı hatırlatması:** Bu faz Track A'dadır çünkü **yeni donanım satın alınmaz**. Aynı yazılım Track B'de (B1) bir Neryth kutusunda paketlenir — kod aynı, dağıtım farklı.

### Adımlar

**A4.1 — Agent mimarisi**

```
neryth-agent (Node.js 22, tek çalıştırılabilir)
├── core/
│   ├── config.ts          — yerel yapılandırma (claim code, sunucu adresi)
│   ├── claim.ts           — eşleştirme akışı
│   ├── buffer.ts          — SQLite store-and-forward
│   ├── uplink.ts          — A3 sözleşmesi istemcisi (REST + MQTT)
│   └── health.ts          — heartbeat, tanılama
├── adapters/
│   ├── types.ts           — TelemetryAdapter arayüzü
│   ├── modbusTcp.ts       — modbus-serial
│   ├── modbusRtu.ts       — modbus-serial (seri)
│   └── opcUa.ts           — node-opcua
├── discovery/
│   ├── networkScan.ts     — port taraması
│   ├── opcUaBrowse.ts     — OPC UA adres uzayı gezme
│   └── profileMatch.ts    — DeviceProfile eşleştirme
└── canonicalize.ts        — F5.4 kalite değerlendirmesi dahil
```

**A4.2 — Adaptör arayüzü**

```typescript
export interface TelemetryAdapter {
  readonly protocol: TelemetryProtocol;

  /** Bağlan. Idempotent. */
  connect(cfg: AdapterConfig, secrets: ResolvedSecrets): Promise<void>;

  /** Keşif — cihazdaki okunabilir tüm noktaları listele. */
  discover(): Promise<RawTagDescriptor[]>;

  /** Sürekli okuma. Pull (poll) veya push (subscribe) — adaptör bilir. */
  subscribe(bindings: PointBinding[], onSample: (s: RawSample) => void): Promise<void>;

  disconnect(): Promise<void>;
  health(): AdapterHealth;
}

/** SALT OKUNUR — KC-7. Yazma metodu arayüzde YOK ve olmayacak. */
```

**A4.3 — Salt-okunur zorlaması (KC-7)**

Üç katmanlı:
1. **Arayüz seviyesi:** `TelemetryAdapter`'da hiçbir yazma metodu yok
2. **Kütüphane seviyesi:** `modbus-serial` yalnızca `readHoldingRegisters` / `readInputRegisters` sarmalayıcılarıyla kullanılır; `writeRegister` çağrıları bir ESLint kuralıyla yasaklanır
3. **Derleme seviyesi:** Build script'i, çıktı bundle'ında yasaklı sembolleri arar (`writeRegister`, `writeCoil`, OPC UA `write`); bulursa **build başarısız olur**

```javascript
// scripts/assert-readonly-build.js — CI'da zorunlu
const FORBIDDEN = ['writeRegister', 'writeCoil', 'writeSingleRegister', 'writeMultipleRegisters', '.write('];
// bundle içinde arar, bulursa exit(1)
```

**A4.4 — Store-and-forward tamponu**

```
SQLite yerel dosya (agent yanında)
  ├── pending_samples  (id, point_id, source_ts, value, quality, ingest_id)
  └── meta             (last_ack_id, buffer_size, oldest_ts)

Kurallar:
  · Varsayılan tampon: 7 gün veya 500 MB (hangisi önce dolarsa)
  · Dolduğunda: EN ESKİ veri atılır (yeni veri daha değerli) + uyarı gönderilir
  · Bağlantı gelince: kronolojik sırayla, batch hâlinde, isHistorical=true ile gönderilir
  · Sunucu ACK'lamadan yerel kayıt SİLİNMEZ
```

**A4.5 — Kurulum yolları**

| Ortam | Yöntem | Komut |
|---|---|---|
| Linux (mevcut sunucu) | Tek satır kurulum | `curl -sSL https://get.neryth.io/agent \| sh -s -- --claim ABC-123` |
| Docker (mevcut host) | Container | `docker run -d --network host -e NERYTH_CLAIM=ABC-123 neryth/agent:1` |
| Windows (fabrika PC) | İmzalı MSI | Sihirbaz: sunucu adresi + claim code |
| Windows servis | NSSM/sc | Otomatik başlatma, çökme kurtarma |

**A4.6 — Eşleştirme (claim) akışı**

```
1. Neryth UI: Tesis → Telemetri → "Kaynak ekle" → tür seç
2. Sistem 6 haneli claim code üretir (15 dk geçerli)
   → TelemetrySource(status=PENDING_CLAIM) + DeviceCredential(claimCode=...)
3. Kullanıcı agent'ı kurar, kodu girer
4. Agent: POST /api/v1/telemetry/claim  { claimCode, agentInfo }
5. Sunucu: kodu doğrular → kalıcı token üretir → tek seferlik döner
   → status = ONLINE, claimCode = null
6. Agent token'ı yerel olarak şifreli saklar (OS keychain / dosya izni 600)
```

> **Kullanıcı hiçbir zaman IP, port, sertifika veya firewall kuralı girmez.** Agent daima **dışa** bağlanır (443/8883).

**A4.7 — Otomatik keşif**

```
Agent claim sonrası otomatik tarama yapar:
  · Modbus TCP: yerel /24 subnet'te :502 port taraması (paralel, 2 sn timeout)
  · OPC UA: :4840 + LDS (Local Discovery Server) sorgusu
  · BACnet: Who-Is broadcast (A8+ fazında)
  · mDNS/SSDP: kendini tanıtan cihazlar
  · MAC OUI: üretici tahmini

Sonuç Neryth'e gönderilir → UI'da "3 cihaz bulundu" listesi
```

**A4.8 — Kaynak yapılandırması**

Agent, sunucudan yapılandırmayı **çeker** (push değil):
```
GET /api/v1/telemetry/agent/config
→ { points: [...], pollIntervalSec, deadbandConfig, secretsRef }
```
- Yapılandırma değişince agent bir sonraki poll'da alır (≤60 sn)
- Sırlar ayrı, kısa ömürlü bir endpoint'ten çekilir ve **diske yazılmaz**

### Veritabanı değişiklikleri
Yok — F2 tabloları.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A4-01` | Birim | Modbus int16 signed/unsigned dönüşümü | 8 senaryo doğru |
| `T-A4-02` | Birim | Modbus float32 — 4 kelime sırası (ABCD/BADC/CDAB/DCBA) | 4/4 doğru |
| `T-A4-03` | Birim | Ölçek/offset uygulaması scaling ÖNCE deadband SONRA | Sıra doğru |
| `T-A4-04` | Birim | Bit-paketli durum kelimesi açma | 16 bit doğru |
| `T-A4-05` | **Derleme** | **Bundle'da yazma sembolü yok (KC-7)** | Build geçer |
| `T-A4-06` | Entegrasyon | Modbus simülatörüne karşı okuma | Değerler eşleşiyor |
| `T-A4-07` | Entegrasyon | OPC UA test sunucusuna karşı okuma + browse | Node'lar listeleniyor |
| `T-A4-08` | Entegrasyon | Bağlantı koptu → SQLite tampona yazıyor | Kayıp yok |
| `T-A4-09` | Entegrasyon | Bağlantı geldi → kronolojik replay, isHistorical=true | Sıra doğru |
| `T-A4-10` | Entegrasyon | Tampon dolunca en eski atılıyor + uyarı | Uyarı var |
| `T-A4-11` | Entegrasyon | ACK gelmeden yerel kayıt silinmiyor | Kayıt duruyor |
| `T-A4-12` | Entegrasyon | Claim akışı — süresi dolmuş kod reddediliyor | 400 |
| `T-A4-13` | Entegrasyon | Ağ taraması cihazları buluyor | ≥1 cihaz |
| `T-A4-14` | Entegrasyon | DeviceProfile eşleşmesi noktaları otomatik oluşturuyor | Noktalar taslak |
| `T-A4-15` | **Doğruluk** | **72 saat sürekli çalışma, bilinen simülatör değerleriyle** | **≥%99.5 completeness + correctness** |
| `T-A4-16` | Dayanıklılık | Agent çökünce servis yeniden başlıyor, tampon korunuyor | Veri kaybı yok |
| `T-A4-17` | Güvenlik | Token diske düz metin yazılmıyor | Şifreli/izinli |
| `T-A4-18` | Güvenlik | Agent yalnızca dışa bağlanıyor (dinleyen port yok) | 0 açık port |
| `T-A4-19` | Performans | 500 nokta, 1 sn poll aralığı | CPU < %20, RAM < 300MB |

> **`T-A4-15` bu fazın en kritik testidir.** 72 saatlik dayanıklılık testi, bilinen değerler üreten bir Modbus/OPC UA simülatörüne karşı çalıştırılır ve her örnek doğrulanır. %99.5 hedefinin gerçek kanıtı budur.

### Doğruluk kontrolü
Bu faz doğruluk zincirinin **en kırılgan halkasıdır** — ham bayt dönüşümü burada yapılır. F5'in 10 bozulma nedeninden 6'sı (kelime sırası, signed/unsigned, ölçek, birim, donmuş değer, saat kayması) bu fazda önlenir.

### Araştırma notları

> **🔬 R-24 — Node.js agent'ı tek çalıştırılabilir dosyaya paketleme**
> **Ajan:** `general-purpose`
> **Soru:** Node 22 agent'ını Windows/Linux için tek dosya olarak paketlemenin en iyi yolu? `pkg` (bakımı durdu?), Node SEA (Single Executable Applications, Node 20+ deneysel), `nexe`, Bun/Deno derleme? Native bağımlılık (`serialport`) olan bir projede hangisi çalışır? Kod imzalama (Windows Authenticode) nasıl yapılır?
> **Çıktı:** Paketleme stratejisi + native modül uyumluluğu + imzalama adımları.
> **Bloklar:** A4.5 — **YÜKSEK ÖNCELİK**

> **🔬 R-25 — Modbus/OPC UA test simülatörleri**
> **Ajan:** `general-purpose`
> **Soru:** CI'da çalıştırılabilecek, Docker'da koşan Modbus TCP ve OPC UA sunucu simülatörleri hangileri? (ModbusPal, diagslave, `node-opcua` sample server, open62541 örnekleri, Prosys OPC UA Simulation Server.) Lisansları CI kullanımına uygun mu? Bilinen değerler üretecek şekilde yapılandırılabilir mi?
> **Çıktı:** CI'ya eklenebilecek Docker imajları + yapılandırma.
> **Bloklar:** T-A4-06, T-A4-07, T-A4-15

> **🔬 R-26 — Ağ taramasının güvenlik/etik sınırları**
> **Ajan:** `general-purpose` + A3 danışma
> **Soru:** Müşteri ağında otomatik port taraması yapmak hangi risklere yol açar? Bazı OT cihazları taramada kilitlenir mi (eski PLC'ler agresif taramaya kötü tepki verir)? Güvenli tarama pratiği nedir (yavaş, sıralı, yalnızca bilinen portlar)? IDS/IPS alarmı üretir mi? Müşteriden açık onay alınmalı mı?
> **Çıktı:** Güvenli tarama profili + onay akışı + "asla tarama" listesi.
> **Bloklar:** A4.7 — **YÜKSEK ÖNCELİK**, yanlış yapılırsa müşteri üretimini durdurabilir

> **🔬 R-27 — OPC UA sertifika güveni ilk bağlantıda**
> **Ajan:** `general-purpose`
> **Soru:** OPC UA sunucusuna ilk bağlanışta sertifika güven ilişkisi nasıl kurulur? Kullanıcıdan ne isteniyor? "Trust on first use" güvenli mi? Sunucu tarafında agent'ın sertifikasını onaylamak gerekiyorsa bu adım müşteriye nasıl anlatılır (bizim "müşteri hiçbir şey yapılandırmaz" ilkemizle çelişiyor)?
> **Çıktı:** Sertifika akışı + UX önerisi.
> **Bloklar:** A4.2, A7

### Kabul kriterleri (DoD)
- [ ] Modbus TCP/RTU ve OPC UA adaptörleri çalışıyor
- [ ] Linux tek satır + Windows MSI kurulumu çalışıyor
- [ ] Claim akışı çalışıyor, kullanıcı IP/port/sertifika girmiyor
- [ ] Store-and-forward 7 gün kesintide veri kaybetmiyor
- [ ] KC-7 build-time assertion aktif ve CI'da zorunlu
- [ ] `T-A4-01…19` tamamı yeşil
- [ ] `T-A4-15` 72 saatlik testte ≥%99.5
- [ ] R-26 güvenli tarama profili uygulandı
- [ ] A3 güvenlik denetimi + A5 production gate geçti

### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| Ağ taraması müşteri OT cihazını bozar | **Orta — yüksek etki** | R-26; varsayılan olarak tarama **KAPALI**, kullanıcı açık onayıyla başlatılır; yavaş/sıralı profil |
| Native modül (serialport) paketleme sorunu | Orta | R-24; Modbus RTU (seri) v1 kapsamından çıkarılabilir — TCP çoğu senaryoyu karşılar |
| OPC UA sertifika akışı müşteriyi zorlar | Orta | R-27; anonim/kullanıcı-şifre bağlantı önce denenir |
| Müşteri PC'si kapanır/uyur | Orta | Kurulumda güç ayarı kontrolü + "agent çevrimdışı" alarmı |

---

## A5 — OEM Telematik API (AEMP / ISO 15143-3)

**Amaç:** Cat, Komatsu, John Deere, Volvo CE, Hitachi gibi üreticilerin bulut API'lerinden telemetri çek. Sahada **hiçbir şey kurulmaz**.
**Ön koşul:** A3
**Donanım:** Yok
**Süre:** 1.5 hafta
**Sorumlu ajan:** A2 (`neryth-fixer`) → gate A4

> **En düşük efor / en hızlı demo oranına sahip faz.** İnşaat, Tarım ve Ulaştırma sektörlerinde müşteri sadece OEM portalından bir API anahtarı verir ve veri akmaya başlar.

### Adımlar

**A5.1 — ISO 15143-3 standart alanları**

| Alan | MeasurementClass | ValueKind | Not |
|---|---|---|---|
| `CumulativeOperatingHours` | RUNNING_HOURS | TOTAL_INCREASING | **En değerli alan** — PM tetikleyicisini otomatikleştirir |
| `CumulativeIdleHours` | RUNNING_HOURS | TOTAL_INCREASING | Rölanti oranı analizi |
| `Location` (lat/lon/alt) | POSITION_GEO | MEASUREMENT | Filo takibi |
| `FuelUsed` (kümülatif) | FUEL_RATE | TOTAL_INCREASING | |
| `FuelRemaining` (%) | FUEL_LEVEL | MEASUREMENT | |
| `DEFRemaining` (%) | LEVEL | MEASUREMENT | |
| `EngineStatus` (on/off) | MACHINE_STATE | STATE | |
| `Distance` / odometer | OTHER | TOTAL_INCREASING | |
| `FaultCodes` (SPN/FMI) | FAULT_CODE | EVENT | **Otomatik iş emri tetikleyicisi** |
| `AverageFuelUsedPerHour` | FUEL_RATE | MEASUREMENT | |
| `MaxSpeed`, `PTO hours`, `Payload` | OTHER | çeşitli | Üreticiye göre değişir |

**A5.2 — Poller mimarisi**

```
BullMQ tekrarlayan job (kaynak başına)
  → OEM API'sine kimlikli istek (OAuth2 veya API key)
  → ISO 15143-3 yanıtını ayrıştır
  → Ekipman seri no ↔ Neryth Part eşlemesi
  → Kanonik örneklere dönüştür
  → A3 ingest hattına iç çağrı (HTTP değil, doğrudan servis)
  → Son çekilen zaman damgası kaydedilir (artımlı çekme)
```

**Çekme sıklığı:** OEM'ler genelde günde 1–4 kez günceller. Varsayılan **4 saatte bir**; API hız sınırlarına saygı.

**A5.3 — Ekipman eşleme**

En kritik adım: OEM'in "Equipment ID / seri no"su ile Neryth'in `Part` kaydını eşlemek.

```
1. İlk çekimde OEM filo listesi alınır
2. UI: "OEM'de 23 ekipman bulundu. Neryth'teki parçalarla eşleştirin."
3. Otomatik öneri: seri no / model adı benzerliği (fuzzy + embedding)
4. Kullanıcı onaylar  ← KC-5 deseni
5. Eşleşmeyen ekipman için "Neryth'te yeni parça oluştur" seçeneği
```

**A5.4 — Sayaç taşması ve geri gidiş**

`CumulativeOperatingHours` gibi TOTAL_INCREASING alanlarda:
- OEM bazen sıfırlanmış değer döndürebilir (ECU değişimi)
- `assessQuality` CounterRegression bayrağı koyar
- Kullanıcıya sorulur: "Sayaç sıfırlandı mı, yoksa veri hatası mı?"

**A5.5 — Çalışma saati köprüsü**

`RUNNING_HOURS` sınıfı bir nokta güncellendiğinde:
```
→ RunningHoursLog satırı yazılır (notes: "Otomatik — OEM telematik")
→ Part.currentRunningHours güncellenir
→ Mevcut PM tetikleyici mantığı çalışır (değiştirilmez)
```

### Veritabanı değişiklikleri
Yok.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A5-01` | Birim | ISO 15143-3 yanıt ayrıştırma (fixture'lar) | 20 alan doğru |
| `T-A5-02` | Birim | Eksik/opsiyonel alanlar hata üretmiyor | Graceful |
| `T-A5-03` | Birim | Sayaç geri gidişi CounterRegression bayrağı alıyor | Bayrak var |
| `T-A5-04` | Entegrasyon | Artımlı çekme — aynı veri iki kez yazılmıyor | duplicates |
| `T-A5-05` | Entegrasyon | Ekipman eşlemesi onaysız bağlanmıyor | Taslak |
| `T-A5-06` | Entegrasyon | Çalışma saati köprüsü `Part.currentRunningHours` güncelliyor | Değer doğru |
| `T-A5-07` | Entegrasyon | Arıza kodu (SPN/FMI) alarm/WO tetikliyor | WO oluştu |
| `T-A5-08` | Entegrasyon | API hatası → kaynak ERROR, uyarı, veri kaybı yok | Durum doğru |
| `T-A5-09` | Entegrasyon | Sektör uyumsuzsa modül kapalı (F4) | 403 |
| `T-A5-10` | Güvenlik | OEM API anahtarı `TelemetrySecret`'te şifreli | Düz metin yok |

### Doğruluk kontrolü
OEM verisi zaten üretici tarafından doğrulanmış geliyor — Neryth'in sorumluluğu **completeness** (her çekim döngüsünde eksiksiz alma) ve **doğru eşleme** (yanlış parçaya yazmama). `expectedIntervalSec` OEM güncelleme sıklığına göre ayarlanır.

### Araştırma notları

> **🔬 R-28 — OEM API erişim koşulları ve gerçek şemalar**
> **Ajan:** `general-purpose`
> **Soru:** Cat (VisionLink), Komatsu (My Komatsu), John Deere (Operations Center), Volvo CE, Hitachi için ISO 15143-3 API erişimi nasıl alınır? Ücretli mi? Geliştirici hesabı gerekiyor mu? Gerçek yanıt şemaları (JSON/XML) nasıl görünüyor — standarda ne kadar uyuyorlar? Sandbox/test ortamı var mı?
> **Çıktı:** Üretici başına erişim adımları + gerçek örnek yanıtlar + sapma listesi.
> **Bloklar:** A5 — **bu fazın uygulanabilirliğini belirler**

> **🔬 R-29 — Üreticiler standarttan ne kadar sapıyor?**
> **Ajan:** `general-purpose`
> **Soru:** ISO 15143-3'ün "19-20 standart alan"ı pratikte her üreticide aynı mı? Hangi üretici hangi alanı atlıyor veya farklı adlandırıyor? Alan bazında uyumluluk matrisi çıkarılabilir mi?
> **Çıktı:** Üretici × alan uyumluluk matrisi → adaptör tasarımını belirler.

### Kabul kriterleri (DoD)
- [ ] En az 1 OEM (tercihen Cat veya John Deere) ile canlı bağlantı kuruldu
- [ ] Ekipman eşleme UI'ı çalışıyor, onaysız bağlanmıyor
- [ ] Çalışma saati köprüsü PM tetikleyicisini besliyor
- [ ] `T-A5-01…10` tamamı yeşil
- [ ] R-28 sonucu: hangi üreticilerin desteklendiği dokümante edildi
- [ ] A4 gate geçti

### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| OEM API erişimi ücretli/zor | **Orta-Yüksek** | R-28 erken; erişim zorsa faz ertelenir (A6'ya öncelik verilir) — Track A'nın diğer fazlarını bloklamaz |
| Üreticiler standarttan çok sapıyor | Orta | R-29 + üretici başına ince adaptör katmanı |

---

## A6 — Maritime Yazılım Yolu (Signal K / NMEA / AMS)

**Amaç:** Gemide **zaten var olan** NMEA 2000 hattı, Signal K sunucusu veya alarm/izleme sistemi (AMS) üzerinden makine verisi al. Yeni donanım yok.
**Ön koşul:** A3, A4
**Donanım:** Yok — mevcut gemi PC'si / mevcut Signal K kutusu
**Süre:** 2.5 hafta
**Sorumlu ajan:** A2 (`neryth-fixer`) + A1 (denizcilik standartları) → gate A4 + A5

> **Track A sınırı:** Gemide çalıştırılabilecek bir PC yoksa veya NMEA hattına fiziksel tap gerekiyorsa, o kısım **B4'e** taşınır. Bu faz yalnızca mevcut altyapıyı kullanır.

### Adımlar

**A6.1 — Üç giriş yolu**

| Yol | Ön koşul | Ne alınır |
|---|---|---|
| **Signal K sunucusu** (varsa) | Gemide Signal K kurulu | REST/WebSocket delta akışı — en kolay yol |
| **NMEA 2000 doğrudan** | Mevcut PC'de CAN arayüzü var | `canboatjs` ile PGN çözümleme |
| **AMS / Modbus** | Alarm-izleme sistemi Modbus sunuyor | A4 Modbus adaptörü kullanılır (yeni kod yok) |

**A6.2 — Signal K adaptörü**

```typescript
// Signal K delta akışı → kanonik örnekler
// WebSocket: ws://signalk-host:3000/signalk/v1/stream?subscribe=all
// Delta formatı: { context, updates: [{ source, timestamp, values: [{path, value}] }] }

const SIGNALK_PATH_MAP: Record<string, { class: MeasurementClass; unit: string }> = {
  'propulsion.main.revolutions':        { class: 'SPEED_RPM',      unit: 'Hz' },   // SK Hz verir!
  'propulsion.main.runTime':            { class: 'RUNNING_HOURS',  unit: 's' },    // SK saniye verir!
  'propulsion.main.coolantTemperature': { class: 'TEMPERATURE',    unit: 'K' },    // SK Kelvin verir!
  'propulsion.main.oilPressure':        { class: 'PRESSURE',       unit: 'Pa' },   // SK Pascal verir!
  'propulsion.main.fuel.rate':          { class: 'FUEL_RATE',      unit: 'm3/s' },
  'tanks.fuel.*.currentLevel':          { class: 'FUEL_LEVEL',     unit: '1' },    // 0..1 oran
  'electrical.batteries.*.voltage':     { class: 'VOLTAGE',        unit: 'V' },
  'navigation.position':                { class: 'POSITION_GEO',   unit: 'deg' },
};
```

> **Kritik doğruluk tuzağı:** Signal K **daima SI birimlerini** kullanır — Kelvin, Pascal, Hz, saniye, m³/s. Kullanıcı °C, bar, RPM, saat bekler. UCUM dönüşümü **zorunludur** ve F5'in "birim uyumsuzluğu" bozulma nedeninin en olası kaynağıdır. Bu eşleme tablosu `T-A6-02` ile birim birim test edilir.

**A6.3 — NMEA 2000 PGN eşlemesi**

| PGN | İçerik | Neryth eşlemesi |
|---|---|---|
| 127488 | Engine Parameters, Rapid | RPM, boost, tilt/trim |
| 127489 | Engine Parameters, Dynamic | Yağ basıncı/sıcaklığı, soğutma suyu sıcaklığı, alternatör gerilimi, yakıt debisi, **motor çalışma saati**, yük %, tork % |
| 127493 | Transmission Parameters | Şanzıman yağ basıncı/sıcaklığı |
| 127505 | Fluid Level | Tank seviyeleri |
| 127508 | Battery Status | Akü gerilimi, akım, sıcaklık |
| 129029 | GNSS Position Data | Konum |
| 130306 | Wind Data | Rüzgâr |
| 128267 | Water Depth | Derinlik |

**A6.4 — ISO 19848 / DNV VIS adlandırma**

Maritime tesislerde `MeasurementPoint.canonicalName` ISO 19848 LocalID formatına uyumlu üretilir:

```
Genel format:   /dnv-v2/vis-3-4a/<primary-item>/meta/qty-<quantity>/pos-<position>
Örnek:          /dnv-v2/vis-3-4a/411.1/C101.663i/meta/qty-temperature/pos-inlet
```

Bu, Neryth'in dahili `canonicalName`'ine **ek** bir alan olarak tutulur (`MeasurementPoint.scaling` JSON'unda değil — ayrı `externalIds` alanı gerekiyorsa F2'ye eklenir).

> **Basitleştirme kararı:** v1'de LocalID **üretilmez**, yalnızca Signal K tarzı nokta yolu kullanılır. ISO 19848 uyumu bir sonraki iterasyona (V8.1) bırakılır — çünkü DNV Vista SDK Node portu yok (R-30).

**A6.5 — Bant genişliği uyarlaması**

```
Bağlantı profili tespit edilir (agent ölçer):
  · Yüksek bant (Starlink)  →  deadband gevşek, 1–5 sn örnekleme
  · Düşük bant (VSAT)       →  deadband sıkı, 60 sn örnekleme, agresif toplu gönderim
  · Bağlantı yok            →  store-and-forward, limanda toplu gönderim
```

**A6.6 — Noon report ön-doldurma**

Mürettebat kabulünün anahtarı:
```
Telemetriden otomatik doldurulur:
  · Ana makine çalışma saati (dönem farkı)
  · Yakıt tüketimi (dönem farkı)
  · Ortalama devir
  · Kat edilen mesafe (GPS)
  · Jeneratör çalışma saatleri

Mürettebat yalnızca ONAYLAR veya düzeltir.
```

> **Bu özellik, "mürettebat sensör kurulumuna direnir mi" riskinin doğrudan panzehiridir:** sistem iş yükü **ekleyen** değil **azaltan** bir şey olarak konumlanır.

### Veritabanı değişiklikleri
Yok. (ISO 19848 LocalID için ileride `MeasurementPoint.externalIds Json?` alanı gerekebilir — V8.1'e ertelendi.)

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A6-01` | Birim | Signal K delta ayrıştırma | Fixture'lar doğru |
| `T-A6-02` | **Birim** | **Signal K SI birim dönüşümü: K→°C, Pa→bar, Hz→RPM, s→saat, oran→%** | **Tüm dönüşümler ±0.01 doğru** |
| `T-A6-03` | Birim | NMEA 2000 PGN 127489 çözümleme | 10 alan doğru |
| `T-A6-04` | Birim | Motor çalışma saati PGN'den doğru çıkarılıyor | Değer doğru |
| `T-A6-05` | Entegrasyon | Signal K test sunucusuna karşı canlı akış | Örnekler geliyor |
| `T-A6-06` | Entegrasyon | Bağlantı profili değişimi deadband'ı ayarlıyor | Ayar değişti |
| `T-A6-07` | Entegrasyon | Uzun kesinti (7 gün) sonrası replay | Veri kaybı yok |
| `T-A6-08` | Entegrasyon | Noon report ön-doldurma doğru değerler üretiyor | Manuel hesapla eşleşiyor |
| `T-A6-09` | Entegrasyon | MARITIME modülü kapalıysa 403 | 403 |
| `T-A6-10` | **Doğruluk** | 72 saat Signal K simülasyonu, bilinen değerler | ≥%99.5 |

> **`T-A6-02` bu fazın en riskli testidir.** Birim dönüşüm hatası sessizdir ve felakettir: 353 K sıcaklığı 353 °C olarak göstermek alarm sistemini anlamsızlaştırır.

### Doğruluk kontrolü
Maritime yolunda birincil doğruluk riski **birim dönüşümü**dür (F5 bozulma nedeni #4). İkincil risk **completeness** — uydu kesintileri. Store-and-forward ikincisini çözer; `T-A6-02` birincisini.

### Araştırma notları

> **🔬 R-30 — DNV Vista SDK ve ISO 19848 Node desteği**
> **Ajan:** `general-purpose`
> **Soru:** `dnv-opensource/vista-sdk` C#/Java/Python sunuyor — TypeScript/Node portu var mı veya planlanıyor mu? LocalID üretimi bir REST servisi olarak sunuluyor mu? Neryth v1'de ISO 19848 uyumu olmadan maritime müşteriye satış yapılabilir mi, yoksa klas kuruluşu bunu şart koşuyor mu?
> **Çıktı:** Node desteği durumu + v1'de gerekli mi kararı.
> **Bloklar:** A6.4

> **🔬 R-31 — Signal K birim sistemi tam referansı**
> **Ajan:** `general-purpose`
> **Soru:** Signal K spesifikasyonunun tam birim tablosunu çıkar — hangi path hangi SI biriminde? Özellikle: `propulsion.*.runTime`, `revolutions`, `coolantTemperature`, `fuel.rate`, `tanks.*.currentLevel`. Sapmalar/istisnalar var mı? Signal K sunucu eklentileri birimi değiştirebilir mi?
> **Çıktı:** Tam path→birim tablosu (koda doğrudan girecek).
> **Bloklar:** A6.2, T-A6-02 — **YÜKSEK ÖNCELİK**

> **🔬 R-32 — Gemide mevcut PC ve Signal K yaygınlığı**
> **Ajan:** `general-purpose` + saha görüşmesi
> **Soru:** Ticari gemilerde (yat değil) Signal K ne kadar yaygın? Çoğu ticari gemide köprüde/makine dairesinde agent kurulabilecek bir Windows PC var mı? AMS (alarm-izleme sistemi) genelde Modbus dışa açıyor mu? Bu, A6'nın gerçekten "donanımsız" olup olmadığını belirler.
> **Çıktı:** Gerçekçilik değerlendirmesi. Eğer çoğu gemide PC yoksa A6'nın büyük kısmı B4'e taşınır.
> **Bloklar:** A6 kapsamı — **YÜKSEK ÖNCELİK**

> **🔬 R-33 — NMEA 2000 hattına salt-okunur bağlanma**
> **Ajan:** `general-purpose`
> **Soru:** Mevcut bir NMEA 2000 ağına dinleyici olarak bağlanmak için ne gerekir? USB-CAN adaptörü donanım sayılır mı (~$150 — Track B'ye mi girer)? Bazı gemi PC'lerinde zaten CAN arayüzü olur mu? Ağa cihaz eklemek NMEA 2000 adres çakışması yaratır mı?
> **Çıktı:** Donanım gerekliliği kararı → A6 mı B4 mü.

### Kabul kriterleri (DoD)
- [ ] Signal K adaptörü çalışıyor, birim dönüşümleri doğrulandı
- [ ] `T-A6-02` tüm birim dönüşümlerinde geçti
- [ ] Bant genişliği uyarlaması çalışıyor
- [ ] Noon report ön-doldurma çalışıyor
- [ ] R-32 sonucuna göre A6 kapsamı netleştirildi (donanım gerekiyorsa ilgili kısım B4'e taşındı)
- [ ] `T-A6-01…10` tamamı yeşil
- [ ] A4 + A5 gate geçti

### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| Ticari gemilerde Signal K yaygın değil | **Yüksek** | R-32; Modbus/AMS yolu birincil, Signal K ikincil olabilir |
| Birim dönüşüm hatası sessizce yanlış veri üretir | Orta | `T-A6-02` + plausibleMin/Max ile ikinci savunma (353 °C makul aralık dışı) |
| CAN adaptörü donanım gerektirir | Orta | R-33; gerekiyorsa o kısım B4'e taşınır, A6 Modbus/SignalK ile sınırlanır |

---

## A7 — Devreye Alma Deneyimi ve Otomatik Keşif

**Amaç:** Müşterinin **en az uğraşacağı** ve **en yüksek doğrulukla bağlanacağı** kurulum akışını inşa et. Bu faz, %99.5 hedefinin insan tarafındaki garantisidir.
**Ön koşul:** A3, A4
**Donanım:** Yok
**Süre:** 3 hafta
**Sorumlu ajan:** A6 (`neryth-ux`) + A7 (`neryth-ai`) + A2 → gate A4 + A3

> **Bu faz ürünün satılabilirliğini belirler.** Teknik mimari mükemmel olsa bile kurulum zorsa ürün rafta kalır.

### Adımlar

**A7.1 — Saha Anketi Sihirbazı (kurulumdan önce)**

```
Adım 1  Tesis profili
        "Bu tesiste kaç makine var?" · "Hangi sektör?"

Adım 2  Kontrol paneli fotoğrafı           ← AI kullanımı
        Kullanıcı panel fotoğrafı yükler
        → Vision modeli: marka/model/protokol tahmini
        → "Bu bir Siemens S7-1200 gibi görünüyor. OPC UA veya
           Modbus TCP ile bağlanabilir."

Adım 3  Ağ ve port durumu
        "Bu makineler bir ağa bağlı mı?" (Evet / Hayır / Bilmiyorum)
        "Tesiste sürekli açık bir bilgisayar var mı?"
        "Panelde ne tür port görüyorsunuz?"
          [ RJ45 Ethernet ] [ 9 pinli seri ] [ Yeşil/mor Siemens konnektör ]
          [ Hiçbiri / bilmiyorum ]        ← görselli seçim, teknik bilgi gerekmez

Adım 4  ERİŞİLEBİLİRLİK SINIFI ataması        ← Bölüm 3.4
        Her makineye 1–6 arası basamak atanır:
          fotoğraf AI tahmini + port cevabı + otomatik keşif (varsa)
        → MachineAccessAssessment kaydı oluşur
        → Basamak 6 çıkarsa KC-9 tetiklenir:
          "Bu makine için PLC kartı gerekiyor gibi görünüyor.
           Ama sadece çalışma saati takibi istiyorsanız, $120'lık bir
           akım kelepçesi PLC'ye hiç dokunmadan bunu çözer.
           Hangisi ihtiyacınızı karşılar?"
          → cevap tier5Considered / tier5RejectedReason olarak kaydedilir

Adım 5  Sonuç — Bağlantı Planı
        → Tesis erişilebilirlik profili (Bölüm 3.4.5)
        → Makine başına: basamak, çözüm, tahmini maliyet
        → Hangi yol (A3 push / A4 agent / A5 OEM / B0 gateway)
        → Aşamalı öneri: "Bugün $0 ile 12 makineyle başlayın"
        → Tahmini kurulum süresi
        → PDF olarak indirilebilir (satış aracı)
        → Donanım gerekiyorsa: BOM + partner yönlendirme (Neryth SATMAZ, KC-10)
```

**A7.2 — Otomatik keşif ve cihaz tanıma**

```
Agent taraması sonucu → Neryth UI

┌─────────────────────────────────────────────────────────┐
│  3 cihaz bulundu                                        │
├─────────────────────────────────────────────────────────┤
│  ☑ Schneider PM5560 · Enerji sayacı   192.168.1.40:502  │
│     ✓ Profil eşleşti — 14 ölçüm noktası hazır           │
│  ☑ ABB ACS580 · Sürücü                192.168.1.55:502  │
│     ✓ Profil eşleşti — 9 ölçüm noktası hazır            │
│  ☐ Bilinmeyen cihaz                   192.168.1.10:4840 │
│     ⚠ OPC UA sunucusu — noktalar taranacak              │
└─────────────────────────────────────────────────────────┘
                    [ Seçilenleri Ekle ]
```

**A7.3 — Cihaz Profil Kütüphanesi**

> **Kurulum süresini 10× kısaltan tek özellik budur.**

**v1 için hedef: 50 profil**

| Kategori | Örnek modeller | Adet |
|---|---|---|
| Enerji sayaçları | Schneider PM5xxx, Siemens PAC, Carlo Gavazzi EM, Janitza UMG | 12 |
| Sürücüler (VFD) | ABB ACS580/880, Danfoss FC, Yaskawa A1000, Schneider ATV | 10 |
| PLC'ler | Siemens S7-1200/1500, Beckhoff CX, Allen-Bradley CompactLogix | 8 |
| Jeneratör kontrolörleri | DSE 7320/8610, ComAp InteliLite, Woodward easYgen | 6 |
| Marine motor (J1939) | Standart PGN seti — üreticiden bağımsız | 4 |
| UPS / güç | APC, Eaton, Riello (Modbus) | 4 |
| HVAC / BMS | Yaygın BACnet cihazları | 6 |

Profil şeması (`DeviceProfile.pointTemplates`):
```jsonc
[
  {
    "canonicalName": "motor.speed",
    "displayName": "Motor Hızı",
    "measurementClass": "SPEED_RPM",
    "canonicalUnit": "/min",
    "valueKind": "MEASUREMENT",
    "rawTag": "40001",
    "dataType": "INT16",
    "scaling": { "factor": 1, "offset": 0, "signed": true },
    "expectedIntervalSec": 5,
    "plausibleMin": 0, "plausibleMax": 3600, "maxRateOfChange": 500
  }
]
```

> **Profil doğrulama kuralı:** Bir profil, gerçek bir cihazda test edilip `verifiedAt` işaretlenmeden "önerilen" olarak gösterilmez; doğrulanmamış profiller "topluluk katkısı — doğrulanmadı" etiketiyle sunulur.

**A7.4 — AI destekli tag eşleme (bilinmeyen cihazlar için)**

```
1. OPC UA Browse / Modbus register map import → ham tag listesi
2. Her tag için bağlam toplanır:
   { rawTag, opcUaDisplayName, opcUaDescription, plcComment,
     dataType, currentValue, engineeringUnit }
3. Embedding: text-embedding-3-small (1536-dim)
4. pgvector ANN araması — kanonik örnek kütüphanesine karşı
   FİLTRE: companyId + facilityId  ← TM-4 savunması, atlanabilir DEĞİL
5. Öneri: canonicalName + measurementClass + unit + scaling + güven
6. TagMappingSuggestion satırı yazılır (denetim izi)
7. UI: öneri gösterilir, kullanıcı ONAYLAR / DÜZELTİR / REDDEDER
8. Onaylanınca MeasurementPoint oluşur (isActive=false, commissionedAt=null)
```

**Güven eşiği:** `confidence < 0.70` → öneri gösterilmez, manuel eşleme akışına düşülür.

**A7.5 — Devreye alma doğrulaması (DAS Katman 1 uygulaması)**

```
┌──────────────────────────────────────────────────────────┐
│  Nokta Doğrulama · Soğutma Suyu Sıcaklığı                │
├──────────────────────────────────────────────────────────┤
│  Ham değer (register 40012):   784                        │
│  Dönüştürülmüş:                78.4 °C                    │
│                                                           │
│  Fiziksel göstergede ne yazıyor?                          │
│  [  78.5  ] °C                                            │
│                                                           │
│  Fark: %0.13   ✓ Kabul edilebilir (< %1)                  │
│                                                           │
│  Doğrulama 1/3 tamamlandı.                                │
│  Makineyi farklı bir çalışma noktasına getirip tekrarlayın│
└──────────────────────────────────────────────────────────┘
```

Otomatik hata teşhisi:
```
Fark > %1 ise sistem olası nedenleri sıralar ve dener:
  · "Kelime sırası yanlış olabilir" → 4 sırayı dener, hangisinin
     girilen değere yaklaştığını gösterir
  · "Ölçek faktörü yanlış olabilir" → girilen/okunan oranını hesaplar
     ve önerir (784 / 78.5 ≈ 10 → factor 0.1 öner)
  · "İşaretli/işaretsiz hatası olabilir" → negatif değer bekleniyor mu
```

**A7.6 — Rehberli doğrulama (canlılık testi)**

```
"Makineyi çalıştırın"  →  agent 30 sn boyunca değer değişimi arar
  Değişti     ✓ Nokta canlı
  Değişmedi   ⚠ "Değer sabit kaldı. Bu nokta gerçekten bu makineye
                 mi ait? Yanlış register olabilir."
```

**A7.7 — Uzaktan destek devralma**

```
Kullanıcı takılırsa: "Yardım iste" butonu
  → Neryth destek ekibine bildirim + oturum bağlamı
  → Destek, kullanıcının onayıyla eşleme oturumuna salt-okunur veya
    ortak düzenleme modunda katılır
  → Tüm destek eylemleri ActivityLog'a yazılır
```

**A7.8 — Otomatik devreye alma dokümanı**

Kurulum bitince PDF üretilir:
- Bağlanan cihaz envanteri
- Ölçüm noktası eşleme tablosu (ham tag → kanonik ad → birim)
- Doğrulama sonuçları (3 nokta, sapma yüzdeleri)
- **Zone/conduit diyagramı** — OT güvenlik ekibi ve IACS UR E27 için
- Baseline başlangıç tarihi ve alarm aktifleşme tarihi

### Veritabanı değişiklikleri
Yok — F2'deki `DeviceProfile`, `TagMappingSuggestion`, `MeasurementPoint.commissioned*` alanları kullanılır.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A7-01` | Birim | Profil eşleştirme — MAC OUI + OPC UA sunucu adı | Doğru profil |
| `T-A7-02` | Birim | Ölçek faktörü otomatik önerisi doğru hesaplanıyor | factor=0.1 |
| `T-A7-03` | Birim | 4 kelime sırası denemesi doğru olanı buluyor | CDAB bulundu |
| `T-A7-04` | Birim | 3 noktalı doğrulama lineer dönüşümü belirliyor | factor+offset doğru |
| `T-A7-05` | Birim | Güven < 0.70 → AI önerisi gösterilmiyor | Öneri yok |
| `T-A7-06` | **Güvenlik** | **AI önerisi onaysız MeasurementPoint oluşturamıyor (KC-5)** | 0 otomatik |
| `T-A7-07` | Güvenlik | pgvector sorgusu companyId+facilityId filtresiz çalışmıyor | Test fail-safe |
| `T-A7-08` | Entegrasyon | Doğrulanmamış nokta alarm üretmiyor, dashboard'da işaretli | Rozet var |
| `T-A7-09` | Entegrasyon | Canlılık testi — değer değişmezse uyarı | Uyarı var |
| `T-A7-10` | Entegrasyon | Devreye alma PDF'i doğru içerik üretiyor | Tüm bölümler |
| `T-A7-11` | e2e | **Baştan sona kurulum: claim → keşif → eşleme → doğrulama → aktif** | < 15 dakika |
| `T-A7-12` | **Kullanılabilirlik** | **5 kişilik test: teknik olmayan kullanıcı yardımsız kurulum** | ≥4/5 başarılı |
| `T-A7-13` | Entegrasyon | Panel fotoğrafı tanıma doğru protokol öneriyor | ≥%70 doğru |
| `T-A7-14` | Entegrasyon | Uzaktan destek eylemleri ActivityLog'a yazılıyor | Kayıt var |
| `T-A7-15` | Birim | Erişilebilirlik Sınıfı ataması — 6 basamak, 20 senaryo | 20/20 doğru |
| `T-A7-16` | **Güvenlik/Ürün** | **Basamak 6 tespit edilince KC-9 sorusu zorunlu soruluyor** | Soru atlanamıyor |
| `T-A7-17` | Entegrasyon | Tesis erişilebilirlik profili doğru toplama yapıyor | Sayılar + maliyet doğru |

> **`T-A7-11` ve `T-A7-12` bu fazın asıl kabul testleridir.** "15 dakikada kurulum" ve "teknik olmayan kullanıcı yardımsız yapabilir" ölçülebilir hedeflerdir.

### Doğruluk kontrolü
Bu faz **doğruluğun insan tarafındaki garantisidir**. F5 Katman 1 (devreye alma doğrulaması) burada uygulanır. Sistemin %99.5 okuması, doğru register'a doğru ölçekle bağlanmış olmasına bağlıdır — bu da yalnızca doğrulama adımıyla garanti edilir.

**Ölçüm:** Devreye alınan nokta sayısı / toplam nokta sayısı. Hedef: **%100** (doğrulanmamış nokta üretime alınmaz).

### Araştırma notları

> **🔬 R-34 — Cihaz profil verisi nereden toplanır?**
> **Ajan:** `general-purpose`
> **Soru:** Yaygın endüstriyel cihazların Modbus register haritaları nereden bulunur? Üretici dokümanları kamuya açık mı? Açık kaynak profil kütüphaneleri var mı (Node-RED contrib'leri, Telegraf örnek yapılandırmaları, `pymodbus` örnekleri, ThingsBoard cihaz profilleri, Home Assistant entegrasyonları)? 50 profili en hızlı nasıl toplarız? Telif/lisans sorunu var mı?
> **Çıktı:** Kaynak listesi + toplama stratejisi + 50 profillik öncelik listesi.
> **Bloklar:** A7.3 — **YÜKSEK ÖNCELİK**, bu fazın değerinin çoğu buradan geliyor

> **🔬 R-35 — Kanonik örnek kütüphanesi (AI eşleme için tohum veri)**
> **Ajan:** `general-purpose` + A7
> **Soru:** AI tag eşleme için pgvector'e konacak "kanonik örnek" kütüphanesi nasıl oluşturulur? ISO 14224 ekipman/ölçüm taksonomisi + Home Assistant `device_class` listesi + Signal K path listesi birleştirilebilir mi? Kaç örnek yeterli? Çok dilli tag isimleri (Almanca PLC yorumları — "Kühlwasser Temp") nasıl ele alınır?
> **Çıktı:** Tohum veri seti tasarımı + çok dil stratejisi.
> **Bloklar:** A7.4

> **🔬 R-36 — Kurulum UX kıyaslaması**
> **Ajan:** `general-purpose`
> **Soru:** MachineMetrics, Amper, Samsara, Augury gibi ürünler kurulumu nasıl yapıyor? Ne kadar sürüyor? Kim yapıyor (müşteri mi, entegratör mü, satıcı mı)? Kamuya açık kurulum videoları/dokümanları var mı? "15 dakika" hedefi gerçekçi mi?
> **Çıktı:** Rakip kurulum akışı analizi + gerçekçi süre hedefi.
> **Bloklar:** A7.1, T-A7-11

> **🔬 R-37 — Partner entegratör ağı modeli**
> **Ajan:** `general-purpose`
> **Soru:** Yazılım şirketleri yerel otomasyon entegratörü ağını nasıl kuruyor? Sertifikasyon programı, komisyon modeli, eğitim materyali nasıl olmalı? Türkiye ve Avrupa'da CMMS/SCADA entegratörü ekosistemi nasıl?
> **Çıktı:** Partner programı taslağı.
> **Bloklar:** ölçeklenme stratejisi (kod bloklamaz)

### Kabul kriterleri (DoD)
- [ ] Saha Anketi Sihirbazı çalışıyor, PDF üretiyor
- [ ] Otomatik keşif cihazları buluyor ve profille eşleştiriyor
- [ ] **50 cihaz profili kütüphanede**, en az 10'u gerçek cihazda doğrulanmış
- [ ] AI tag eşleme çalışıyor, insan onayı zorunlu (KC-5)
- [ ] 3 noktalı devreye alma doğrulaması çalışıyor, otomatik hata teşhisi öneriyor
- [ ] `T-A7-11`: baştan sona kurulum < 15 dakika
- [ ] `T-A7-12`: 5 kişilik kullanılabilirlik testinde ≥4/5 başarı
- [ ] Devreye alma PDF'i zone/conduit diyagramı içeriyor
- [ ] **Erişilebilirlik Sınıfı (1–6) her makineye atanıyor, tesis profili üretiliyor**
- [ ] **KC-9 zorunlu sorusu atlanamıyor (`T-A7-16`)**
- [ ] A3 güvenlik + A4 gate geçti

### Riskler
| Risk | Olasılık | Azaltma |
|---|---|---|
| 50 profil toplamak beklenenden uzun sürer | **Orta-Yüksek** | R-34 erken; v1'de 20 profille başlanabilir (en yaygın enerji sayacı + sürücü), kalanı sürekli eklenir |
| AI eşleme doğruluğu düşük çıkar | Orta | Güven eşiği yüksek tutulur (0.70+); düşük güvende manuel akışa düşer — ürün yine çalışır |
| 15 dakika hedefi gerçekçi değil | Orta | R-36 ile kalibre edilir; hedef gerekirse 30 dakikaya revize edilir ve belgelenir |
| Teknik olmayan kullanıcı yine de yapamaz | Orta | Uzaktan destek devralma (A7.7) her zaman kaçış yolu |

---

## A8 — Telemetri Dashboard Sayfası ve UI/UX

**Amaç:** Telemetri verisini izlemek için yeni bir dashboard sayfası. Çok güzel, kolay anlaşılır, mobil uyumlu.
**Ön koşul:** A1, A3, F4, F5
**Donanım:** Yok
**Süre:** 2.5 hafta
**Sorumlu ajan:** A6 (`neryth-ux`) + A2 → gate A4

### Adımlar

**A8.1 — Bilgi mimarisi**

```
Dashboard (mevcut)
└── Telemetri  ← YENİ ana navigasyon öğesi (yalnızca modül açıksa görünür)
    ├── Genel Bakış        — tesis sağlık skoru, canlı özet, alarm akışı
    ├── Ölçüm Noktaları    — liste, filtre, arama, durum
    ├── Nokta Detayı       — zaman serisi grafiği, istatistik, alarm geçmişi
    ├── Kaynaklar          — agent/connector durumu, sağlık, kurulum
    ├── Alarmlar           — aktif/geçmiş, onaylama, WO bağlantısı
    ├── Veri Kalitesi      — DAS raporu, SLO durumu, sorunlu noktalar
    └── Kurulum            — Saha Anketi, keşif, eşleme (A7 akışları)
```

**A8.2 — Genel Bakış sayfası düzeni**

```
┌────────────────────────────────────────────────────────────────────┐
│  TELEMETRİ · Marmara Tesisi                        [ Kurulum ]     │
├────────────────────────────────────────────────────────────────────┤
│  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌───────────┐ │
│  │  99.7%       │ │  142 / 148   │ │   3          │ │  2        │ │
│  │  Veri        │ │  Nokta       │ │  Aktif       │ │  Kaynak   │ │
│  │  Doğruluğu   │ │  Çevrimiçi   │ │  Alarm       │ │  Çevrimiçi│ │
│  │  ▲ SLO ✓     │ │              │ │  1 kritik    │ │           │ │
│  └──────────────┘ └──────────────┘ └──────────────┘ └───────────┘ │
│                                                                     │
│  CANLI DEĞERLER                              Son güncelleme: 3 sn   │
│  ┌────────────────────────────────────────────────────────────┐    │
│  │ Ana Makine · Soğutma Suyu      78.4 °C   ▁▂▃▅▆▅▃▂  ✓        │    │
│  │ Ana Makine · Devir            1450 /min  ▃▃▄▅▅▄▃▃  ✓        │    │
│  │ Jeneratör 1 · Çalışma Saati  12 847 h   ▁▁▂▂▃▃▄▄  ✓        │    │
│  │ Pompa 3 · Titreşim             4.8 mm/s  ▂▃▄▆▇█▇▆  ⚠ Uyarı  │    │
│  └────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  ┌─────────────────────────────┐ ┌────────────────────────────┐    │
│  │  SON ALARMLAR               │ │  GÜVENİLİRLİK (A1)         │    │
│  │  ⚠ Pompa 3 titreşim yüksek  │ │  Bad Actor: Pompa 3        │    │
│  │    12 dk önce · WO #4821    │ │  MTBF: 412 saat ▼ %18      │    │
│  │  ● Jeneratör 2 çevrimdışı   │ │  PM Uyumu: %87 ▲           │    │
│  │    2 saat önce              │ │  Tekrarlayan arıza: 2      │    │
│  └─────────────────────────────┘ └────────────────────────────┘    │
└────────────────────────────────────────────────────────────────────┘
```

**A8.3 — Tasarım ilkeleri**

| İlke | Uygulama |
|---|---|
| **Sayı değil, anlam** | "78.4 °C" tek başına anlamsız. Yanında sparkline (trend), eşiğe uzaklık ve durum rozeti olur |
| **Kalite görünür** | `UNCERTAIN` veri kesikli çizgi, `BAD` veri boşluk. Kullanıcı kötü veriyi iyi sanmaz |
| **Doğrulanmamış nokta işaretli** | `commissionedAt = null` → gri, "Doğrulama bekliyor" rozeti, grafikte soluk |
| **Boş durum yol gösterir** | Veri yoksa boş grafik değil, "Nasıl bağlanırım?" kartı ve kurulum CTA'sı |
| **Mobil öncelikli** | Teknisyen sahada telefonla bakar. Kartlar tek sütuna iner, grafikler dokunmatik zoom |
| **Renk anlam taşır, tek başına iletişim kurmaz** | Erişilebilirlik: renk + ikon + metin birlikte (WCAG 2.1 AA) |
| **Yoğunluk ayarlanabilir** | "Kompakt" / "Rahat" görünüm — 20 nokta ile 500 nokta aynı sayfada çalışmalı |

**A8.4 — Nokta Detayı sayfası**

```
· Zaman serisi grafiği (zoom, pan, aralık seçimi: 1s / 24s / 7g / 30g / özel)
· Eşik çizgileri (warning/critical) grafik üzerinde bantlar hâlinde
· Baseline bandı (p05–p95) arka planda gölge — "normal nedir" görsel olarak belli
· İstatistik kutusu: min/ort/maks/std sapma, son 24 saat
· Kalite şeridi: grafik altında GOOD/UNCERTAIN/BAD renk bandı
· Alarm geçmişi: bu noktadan çıkan alarmlar ve bağlı iş emirleri
· Ham veri tablosu (indirilebilir CSV)
· "Bu nokta nasıl yapılandırıldı?" — ham tag, ölçek, doğrulama kaydı (şeffaflık)
```

**A8.5 — Veri Kalitesi sayfası (DAS görünürlüğü)**

```
┌────────────────────────────────────────────────────────────┐
│  VERİ KALİTESİ                              Son 30 gün      │
├────────────────────────────────────────────────────────────┤
│  Tesis Doğruluk Skoru        99.7%    ✓ SLO karşılandı     │
│  ████████████████████████████████████░  hedef %99.5        │
│                                                             │
│  Bütünlük  99.8%  │  Doğruluk  99.7%  │  Tazelik  99.9%    │
│                                                             │
│  DİKKAT GEREKTİREN NOKTALAR                                 │
│  ┌────────────────────────────────────────────────────┐    │
│  │ Pompa 3 · Titreşim         94.2%  FAIL  → WO #4830 │    │
│  │   Sebep: 1 247 örnek eksik (agent 3 saat çevrimdışı)│   │
│  │ Kazan · Basınç             98.1%  DEGRADED         │    │
│  │   Sebep: 23 örnek aralık dışı (sensör kayması?)    │    │
│  │ Kompresör 2 · Sıcaklık     —      INSUFFICIENT     │    │
│  │   Sebep: Örnekleme aralığı tanımlı değil  [ Ayarla ]│   │
│  └────────────────────────────────────────────────────┘    │
└────────────────────────────────────────────────────────────┘
```

> **Bu sayfa müşteriye "%99.5 doğruluk" taahhüdünün kanıtıdır.** Rakiplerin çoğunda böyle bir şeffaflık yok — bu bir satış argümanı.

**A8.6 — Kaynaklar sayfası**

Her connector/agent için: durum, son görülme, sürüm, hata sayacı, tampon doluluk, bağlı nokta sayısı, "yeniden başlat" / "yapılandırmayı yenile" eylemleri.

**A8.7 — Gerçek zamanlı güncelleme**

```
· WebSocket veya SSE ile canlı değer akışı
· Yalnızca görünür noktalar abone olur (viewport-based subscription)
· Sekme arka plandayken güncelleme durur (pil/bant tasarrufu)
· Bağlantı koparsa: "Canlı bağlantı kesildi, son güncelleme 2 dk önce" bandı
```

**A8.8 — Boş durumlar (empty states)**

| Durum | Gösterilen |
|---|---|
| Hiç kaynak yok | "Henüz veri kaynağı yok. Nasıl bağlanacağınızı öğrenin →" + 3 yol kartı (A3/A4/A5) |
| Kaynak var, nokta yok | "Kaynak bağlı ama ölçüm noktası tanımlı değil. Keşfi başlat →" |
| Nokta var, doğrulanmamış | "4 nokta doğrulama bekliyor. Doğrulamayı tamamla →" |
| Veri var, baseline tamamlanmadı | "Baseline toplanıyor · 12 gün kaldı. Alarmlar bu süre sonunda aktifleşecek." |

**A8.9 — i18n**

Tüm metinler `frontend/src/i18n/locales/*.json` içine; 11 dil. Türkçe çeviri kalitesi kritik (proje sahibi Türkçe konuşuyor).

Yeni namespace: `telemetry.*`

### Veritabanı değişiklikleri
Yok.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-A8-01` | Bileşen | Modül kapalıysa navigasyon öğesi DOM'da yok | null |
| `T-A8-02` | Bileşen | `UNCERTAIN` veri kesikli çizgi olarak render ediliyor | Stil doğru |
| `T-A8-03` | Bileşen | `BAD` veri grafikte boşluk bırakıyor | Nokta yok |
| `T-A8-04` | Bileşen | Doğrulanmamış nokta rozetle işaretli, alarm göstermiyor | Rozet var |
| `T-A8-05` | Bileşen | Boş durumlar doğru CTA gösteriyor | 4 senaryo |
| `T-A8-06` | Bileşen | Baseline devam ederken kalan gün doğru | Sayı doğru |
| `T-A8-07` | Erişilebilirlik | WCAG 2.1 AA — kontrast, klavye, ekran okuyucu | axe 0 ihlal |
| `T-A8-08` | Erişilebilirlik | Durum yalnızca renkle iletilmiyor | İkon+metin var |
| `T-A8-09` | Görsel regresyon | Anlık görüntü karşılaştırma (Playwright) | Fark yok |
| `T-A8-10` | Responsive | 375px / 768px / 1440px | Düzen bozulmuyor |
| `T-A8-11` | Performans | 500 nokta listesi render | < 1 sn, sanal liste |
| `T-A8-12` | Performans | 10.000 veri noktalı grafik | < 500 ms, downsample |
| `T-A8-13` | Entegrasyon | WebSocket kesilince uyarı bandı | Band görünüyor |
| `T-A8-14` | Entegrasyon | Sekme arka planda → güncelleme duruyor | 0 istek |
| `T-A8-15` | i18n | Tüm metinler çevrilmiş, sabit string yok | 0 hardcoded |
| `T-A8-16` | e2e | Genel bakış → nokta detayı → CSV indirme | Akış tamam |
| `T-A8-17` | Güvenlik | Başka tesisin noktası URL manipülasyonuyla açılmıyor | 403/404 |

### Doğruluk kontrolü
UI, doğruluğu **görünür** kılar. `T-A8-02/03/04` kötü verinin iyi gibi gösterilmemesini garanti eder — bu, doğruluk zincirinin son halkasıdır. Grafik downsampling (`T-A8-12`) **yalnızca görüntüleme** içindir; indirilen CSV ham veriyi verir (F5 kuralı: LTTB historian'da kullanılmaz).

### Araştırma notları

> **🔬 R-38 — Grafik kütüphanesi seçimi**
> **Ajan:** `general-purpose`
> **Soru:** Neryth'te şu an hangi grafik kütüphanesi kullanılıyor? Zaman serisi için (10k+ nokta, zoom/pan, eşik bantları, kalite şeridi) hangisi uygun: Recharts (mevcut olabilir), uPlot (çok hızlı), Apache ECharts, Lightweight Charts? Mobil dokunmatik desteği? Bundle boyutu?
> **Çıktı:** Kütüphane önerisi + mevcut kullanımla tutarlılık.
> **Bloklar:** A8.4

> **🔬 R-39 — Gerçek zamanlı taşıma: WebSocket vs SSE**
> **Ajan:** `general-purpose`
> **Soru:** Neryth'te şu an WebSocket altyapısı var mı? Telemetri canlı akışı için WS mi SSE mi? Caddy reverse proxy arkasında hangisi daha sorunsuz? Çok kiracılı ortamda bağlantı başına yetkilendirme nasıl yapılır? Ölçeklenme (1000 eşzamanlı bağlantı)?
> **Çıktı:** Taşıma seçimi + yetkilendirme deseni.
> **Bloklar:** A8.7

> **🔬 R-40 — Sanal liste ve büyük veri render performansı**
> **Ajan:** `general-purpose`
> **Soru:** 500+ ölçüm noktasını canlı güncellemeyle render etmek için React'te doğru desen? `react-window`/`react-virtuoso` mevcut projeye uyar mı? Her nokta güncellemesinde tüm liste yeniden render olmasın diye state yönetimi nasıl kurulmalı (Zustand selector'ları)?
> **Çıktı:** Performans mimarisi.
> **Bloklar:** A8.2, T-A8-11

### Kabul kriterleri (DoD)
- [ ] 7 alt sayfa çalışıyor
- [ ] Modül kapalıysa navigasyon ve route yok (F4 uyumlu)
- [ ] Kalite bayrakları görsel olarak ayırt edilebiliyor
- [ ] Boş durumlar yol gösteriyor
- [ ] `T-A8-01…17` tamamı yeşil
- [ ] WCAG 2.1 AA — axe 0 ihlal
- [ ] 375px'te tam kullanılabilir
- [ ] 11 dilde çeviri tamam, Türkçe gözden geçirildi
- [ ] A6 (`neryth-ux`) tasarım incelemesi + A4 gate geçti

### Riskler
| Risk | Azaltma |
|---|---|
| 500 nokta ile performans sorunu | R-40 + sanal liste + viewport-based abonelik |
| Gerçek zamanlı bağlantı ölçeklenmez | R-39; gerekirse polling'e düşülür (5 sn) — ürün yine çalışır |
| Dashboard "sayı çorbası" olur | A6 tasarım incelemesi zorunlu; her sayının yanında bağlam kuralı |

---

# TRACK B — DONANIMLI

> **Giriş kapısı:** Bölüm 3.3'teki dört koşulun tamamı sağlanmadan bu track'e başlanmaz.
> **Temel avantaj:** Track A'nın tüm altyapısı (kanonik model, ingest sözleşmesi, adaptör SDK, DAS, dashboard) hazır. Track B yalnızca **yeni veri kaynakları** ekler — yeni mimari kurmaz.

---

## B0 — Erişim Katmanı Danışmanlığı (Haberleşme Modülü Yolu)

**Amaç:** Erişim Merdiveni Basamak 3, 4 ve 6'daki makineler için — yani **haberleşme modülü / gateway gereken** makineler için — Neryth'in donanım satmadan değer üreten katmanını kur.
**Ön koşul:** A7 (Erişilebilirlik Sınıfı ataması), Track geçiş kapısı
**Donanım:** **Var — ama Neryth satmaz.** Müşteri/partner tedarik eder.
**Süre:** 2 hafta
**Sorumlu ajan:** A1 (uyumluluk matrisi) + A2 (uygulama) + A6 (UX) → gate A4

> **Bu faz, "illa haberleşme modülü olacak" gerçeğinin ürün cevabıdır.** Neryth modülü satmaz; hangi modülün gerektiğini bilir, söyler, kurulunca çalışır.

### Adımlar

**B0.1 — Uyumluluk matrisi (ana çıktı)**

Eski PLC ailesi → gereken donanım → çıkan protokol eşlemesi. Bu, `DeviceProfile` benzeri bir referans veri kütüphanesidir.

| PLC ailesi | Mevcut port | Önerilen çözüm | Basamak | Tahmini maliyet | Çıkan protokol | PLC programına dokunulur mu |
|---|---|---|---|---|---|---|
| Siemens S7-1200/1500 | Ethernet (dahili) | **Yok — yazılım yeter** | 1 | $0 | OPC UA / S7comm | Hayır |
| Siemens S7-300/400 (CP'li) | Ethernet (CP 343-1) | Yok — yazılım yeter | 2 | $0 | S7comm | Hayır |
| Siemens S7-300/400 (CP'siz) | MPI / Profibus | Protokol gateway (Anybus, Deltalogic) | 4 | ~€400–700 | Modbus TCP | Hayır |
| Siemens S7-200 | PPI (RS-485) | Seri→Ethernet + PPI dönüştürücü | 3–4 | ~$200–400 | Modbus TCP | Genelde hayır |
| Allen-Bradley CompactLogix / ControlLogix | Ethernet (dahili) | Yok — yazılım yeter | 1–2 | $0 | EtherNet/IP | Hayır |
| Allen-Bradley SLC 500 / MicroLogix | DH-485 / RS-232 | 1761-NET-ENI veya harici gateway | 4 | ~$300–600 | EtherNet/IP | Hayır |
| Allen-Bradley PLC-5 | DH+ | DH+ → Ethernet gateway | 4 | ~$600–1000 | EtherNet/IP | Hayır |
| Mitsubishi FX serisi | RS-422/485 (SC-09) | Seri→Ethernet dönüştürücü | 3 | ~$150–300 | MC Protocol / Modbus | Hayır |
| Omron CJ/CS | Toolbus / RS-232 | Seri→Ethernet veya Ethernet kartı | 3–6 | ~$200–800 | FINS | Kart eklenirse evet |
| Schneider Modicon M340/M580 | Ethernet (dahili) | Yok | 1 | $0 | Modbus TCP | Hayır |
| Schneider Twido / M221 | Seri | Seri→Ethernet | 3 | ~$150–300 | Modbus TCP | Hayır |
| ⚠️ **Hiçbir port yok / kapalı sistem** | — | **CT akım kelepçesi (Basamak 5)** | 5 | ~$120 | HTTP/MQTT | **Hayır — makineye hiç dokunulmaz** |
| ⚠️ **Rack'e kart ekleme** (son çare) | boş slot | CP 343-1 / 1756-EN2T / eşdeğeri | 6 | **$500–1500** | çeşitli | **Genelde EVET** |

> Bu matris **eksik olarak doğar ve büyür.** v1'de yukarıdaki 12 satırla başlanır; her saha kurulumundan sonra genişletilir. Doğrulanmamış satırlar UI'da "topluluk bilgisi — doğrulanmadı" etiketiyle gösterilir (`DeviceProfile.verifiedAt` deseni).

**B0.2 — BOM üretici**

Erişilebilirlik Sınıfı 3, 4 veya 6 olan her makine için otomatik satın alma listesi:

```
MAKİNE: Pres Hattı 2 · Siemens S7-300 (CP'siz)
ERİŞİLEBİLİRLİK: Basamak 4 — tescilli programlama portu (MPI)

ÖNERİLEN ÇÖZÜM
  Anybus Communicator MPI/Profibus → Modbus TCP
  Tahmini fiyat: €450–650
  Tedarikçi: HMS Networks yetkili distribütörü (liste →)
  Kurulum: mevcut MPI portuna kablo — PLC durdurulmaz, programa dokunulmaz
  Tahmini kurulum süresi: 1–2 saat

ALTERNATİF (daha ucuz, daha az veri)
  CT akım kelepçesi — €110
  Verir: çalışma saati, çalışıyor/boşta/kapalı
  Vermez: proses değerleri, arıza kodları
  → Sadece çalışma saati takibi istiyorsanız bu yeterli.

⚠ Neryth bu donanımı satmaz. Kurulum için partner listesi →
```

**B0.3 — Partner yönlendirme akışı**

```
1. BOM üretilir
2. "Kurulum yardımı istiyorum" → tesis konumuna göre partner listesi
3. Talep partnere iletilir (müşteri onayıyla, veri paylaşımı sınırlı:
   makine listesi + gereken donanım, telemetri verisi PAYLAŞILMAZ)
4. Durum takibi: MachineAccessAssessment.referredToPartnerAt / partnerName / resolvedAt
5. Kurulum tamamlanınca → otomatik keşif tetiklenir → cihaz görünür
```

**B0.4 — KC-9 zorunlu kapısı (Basamak 6 koruması)**

```
Basamak 6 önerilecekse sistem ZORUNLU olarak sorar:

┌──────────────────────────────────────────────────────────────┐
│  ⚠ Bu makine için PLC'ye haberleşme kartı gerekiyor          │
├──────────────────────────────────────────────────────────────┤
│  Bu işlem:                                                    │
│   · PLC'nin durdurulmasını gerektirir (üretim duruşu)        │
│   · PLC programının değiştirilmesini gerektirebilir           │
│   · Garanti / CE uygunluğunu etkileyebilir                    │
│   · Maliyet: €500–1500 + işçilik                              │
│                                                               │
│  Bu makineden ne öğrenmek istiyorsunuz?                       │
│   ○ Sadece çalışma saati ve çalışıyor/durdu                   │
│     → €110'luk akım kelepçesi yeterli, PLC'ye dokunulmaz  ✓  │
│   ○ Proses değerleri (sıcaklık, basınç, hız) de gerekli       │
│     → Haberleşme kartı gerekli. Devam et →                    │
└──────────────────────────────────────────────────────────────┘

Cevap MachineAccessAssessment.tier5Considered / tier5RejectedReason'a yazılır.
Bu soru ATLANAMAZ (T-B0-04).
```

**B0.5 — Kurulum sonrası otomatik devralma**

Modül takıldığı anda Neryth tarafında **sıfır ek geliştirme** olmalı:
- Otomatik keşif (A4.7) yeni cihazı bulur
- `DeviceProfile` eşleşir → noktalar taslak olarak oluşur
- Devreye alma doğrulaması (A7.5) başlar
- `MachineAccessAssessment.resolvedAt` işaretlenir

### Veritabanı değişiklikleri

| Migration | İçerik | Kırıcı mı |
|---|---|---|
| `20261101000000_machine_access_assessment` | `machine_access_assessments` tablosu (Bölüm 3.4.4) | Hayır (yeni tablo) |

`Part`, `Company`, `Facility` modellerine yalnızca ilişki alanı eklenir — şema değişmez.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-B0-01` | Birim | Uyumluluk matrisi eşleştirme — 12 PLC ailesi | 12/12 doğru öneri |
| `T-B0-02` | Birim | BOM üretici doğru donanım + maliyet çıkarıyor | Fiyat aralığı doğru |
| `T-B0-03` | Birim | Basamak 5 alternatifi her Basamak 6 önerisinde üretiliyor | Alternatif var |
| `T-B0-04` | **Ürün kuralı** | **KC-9 sorusu atlanamıyor — cevap kaydedilmeden ilerlenmiyor** | Akış bloklanıyor |
| `T-B0-05` | Entegrasyon | Partner yönlendirmede telemetri verisi paylaşılmıyor | Yalnızca makine+donanım |
| `T-B0-06` | **Ürün kuralı** | **UI'da satın alma/ödeme akışı YOK (KC-10)** | 0 sepet/ödeme öğesi |
| `T-B0-07` | Entegrasyon | Kurulum sonrası otomatik keşif tetikleniyor | Cihaz bulundu |
| `T-B0-08` | Entegrasyon | `resolvedAt` işaretleniyor, tesis profili güncelleniyor | Sayılar değişti |
| `T-B0-09` | Güvenlik | Başka tesisin erişim değerlendirmesi görünmüyor | 403 |

### Doğruluk kontrolü

B0 doğrudan veri okumaz — ama **yanlış donanım önerisi** kurulumu başarısız kılar ve dolaylı olarak doğruluğu sıfırlar. Ölçüm: `MachineAccessAssessment` kayıtlarında **öneri doğruluk oranı** = kurulumu başarıyla tamamlanan öneri / toplam öneri. Hedef ≥%90. Başarısız öneriler matrisi düzeltmek için geri beslenir.

### Araştırma notları

> **🔬 R-51 — Eski PLC ailelerinden veri çekme yolları ve uyumluluk matrisi**
> **Ajan:** `general-purpose` (derin araştırma)
> **Soru:** Şu PLC aileleri için veri çıkarma seçenekleri neler: Siemens S7-200/300/400 (CP'li ve CP'siz), Allen-Bradley SLC 500 / MicroLogix / PLC-5, Mitsubishi FX/Q, Omron CJ/CS, Schneider Twido/M221, Delta, LS Electric? Her biri için: mevcut portlar, gereken harici gateway modelleri (Anybus, Moxa MGate, Deltalogic, Prosoft, ICP DAS), **gerçek 2026 fiyatları**, ve kritik soru — **PLC programına dokunmak gerekiyor mu?** Hangi durumlarda rack'e kart eklemek zorunlu?
> **Çıktı:** Bölüm B0.1'deki matrisin doğrulanmış ve genişletilmiş hâli (hedef: 25+ satır), fiyatlar ve kaynaklarla.
> **Bloklar:** B0.1 — **YÜKSEK ÖNCELİK**

> **🔬 R-52 — PLC'ye haberleşme kartı eklemenin gerçek riskleri**
> **Ajan:** `general-purpose` + saha görüşmesi
> **Soru:** Çalışan bir PLC rack'ine haberleşme kartı eklemek pratikte ne gerektiriyor? PLC durdurmak şart mı (hot-swap destekleyen aileler var mı)? PLC programına dokunmak ne sıklıkla gerekiyor? Makine CE uygunluğu / garanti gerçekten etkileniyor mu, yoksa bu abartılan bir korku mu? Otomasyon mühendisleri bu işi nasıl fiyatlıyor (işçilik)? Gemide klas kuruluşu ne diyor?
> **Çıktı:** Gerçekçi risk değerlendirmesi + KC-9 uyarı metninin doğruluğu + tipik işçilik maliyeti.
> **Bloklar:** B0.4 — uyarı metni abartılı olursa güven kaybı, hafif olursa müşteri zarar görür

> **🔬 R-53 — Seri→Ethernet dönüştürücü pazarı ve güvenilirliği**
> **Ajan:** `general-purpose`
> **Soru:** Basamak 3 için (RS-232/485 → Ethernet) endüstriyel ortamda güvenilir, ucuz seçenekler? Moxa NPort, USR-IOT, Waveshare, ICP DAS karşılaştırması. Ucuz Çin menşeli cihazlar endüstriyel ortamda (gürültü, sıcaklık, 7/24) dayanıyor mu? Modbus RTU→TCP köprüleme yaparken zamanlama/timeout sorunları? Fiyat/güvenilirlik dengesi nerede?
> **Çıktı:** Önerilen model listesi + kaçınılacaklar + fiyat aralıkları.
> **Bloklar:** B0.1, B0.2

> **🔬 R-54 — Partner entegratör komisyon ve sorumluluk modeli**
> **Ajan:** `general-purpose` (R-37'nin devamı)
> **Soru:** Yazılım firması donanım satmadan partner yönlendirme yaparken hukuki sorumluluk nerede başlar/biter? Komisyon modeli nasıl kurulur (referral fee, revenue share)? Partner yanlış kurulum yaparsa Neryth sorumlu olur mu? Sözleşmede ne olmalı? Türkiye ve AB'de farklı mı?
> **Çıktı:** Partner sözleşmesi ana maddeleri + sorumluluk sınırı.
> **Bloklar:** B0.3 — ticari, kod bloklamaz

### Kabul kriterleri (DoD)
- [ ] Uyumluluk matrisi ≥25 satır (R-51 sonrası), her satır kaynaklı
- [ ] BOM üretici somut model + fiyat + tedarikçi çıkarıyor
- [ ] **Her Basamak 6 önerisinde Basamak 5 alternatifi zorunlu gösteriliyor (`T-B0-03`)**
- [ ] **KC-9 sorusu atlanamıyor (`T-B0-04`)**
- [ ] **UI'da hiçbir satın alma/ödeme akışı yok (`T-B0-06`, KC-10)**
- [ ] Partner yönlendirmede telemetri verisi paylaşılmıyor
- [ ] Kurulum sonrası otomatik devralma çalışıyor
- [ ] `T-B0-01…09` tamamı yeşil
- [ ] A4 gate geçti

### Riskler

| Risk | Olasılık | Etki | Azaltma |
|---|---|---|---|
| Yanlış donanım önerisi → başarısız kurulum, güven kaybı | Orta | Yüksek | R-51 ile matris doğrulanır; doğrulanmamış satırlar etiketli; öneri doğruluk oranı ölçülür |
| **Neryth farkında olmadan donanım tedarikçisine dönüşür** | **Orta** | **Yüksek** | KC-10 + `T-B0-06`; UI'da satın alma akışı yasak; ticari kural yazılı |
| KC-9 uyarısı abartılı → müşteri gereksiz yere vazgeçer | Orta | Orta | R-52 ile metin kalibre edilir |
| Partner ağı yoksa yönlendirme boşa çıkar | Orta | Orta | v1'de "kendi entegratörünüze verin" seçeneği + BOM PDF'i her zaman indirilebilir |

---

## B1 — Neryth Edge Agent (Paketli Cihaz)

**Amaç:** A4'te yazılan agent yazılımını, tesiste çalıştırılacak bilgisayarı olmayan müşteriler için önceden yapılandırılmış bir cihazda paketle.
**Ön koşul:** Track A tamamı, A4, A7
**Donanım:** **Var** — Revolution Pi CM5 sınıfı endüstriyel edge PC (~€200–500, RFQ gerekli)
**Süre:** 4 hafta
**Sorumlu ajan:** A2 (`neryth-fixer`) + A3 (`neryth-cybersec`) → gate A4 + A5

### Adımlar

**B1.1 — Donanım seçimi ve RFQ**

| Aday | Fiyat | Avantaj | Dezavantaj |
|---|---|---|---|
| **Revolution Pi (CM5)** | ~€200–500 (tahmin) | Standart Raspberry Pi OS, devasa topluluk, DIN ray, modüler I/O, **CM5 üretimi ≥Ocak 2036 garantili** | Endüstriyel sertifikasyon sınırlı |
| Teltonika RUT956 | $247–421 (doğrulanmış) | Ucuz, çift SIM LTE, RS232/485 portları var | Sınırlı hesaplama gücü |
| Siemens IOT2050 | ~$374 (tek veri noktası) | Siemens tesislerinde doğal | Daha kapalı ekosistem |
| Advantech / Moxa | Teklif bazlı | Endüstriyel sağlamlık | Fiyat opak, teslimat süresi |

> **Ön seçim:** Revolution Pi CM5. Gerekçe: aynı Node.js agent'ı hiçbir port olmadan çalışır, uzun ömürlü tedarik garantisi var, açık ekosistem. **RFQ sonucuna göre kesinleşir.**

**B1.2 — Cihaz imajı (golden image)**

```
· Raspberry Pi OS Lite (64-bit) tabanlı
· neryth-agent servisi (systemd, otomatik yeniden başlatma)
· Salt-okunur kök dosya sistemi + yazılabilir overlay (güç kesintisi dayanıklılığı)
· İlk açılışta: captive portal veya küçük ekranda claim code gösterimi
· Otomatik OTA güncelleme (A/B partition — güncelleme başarısızsa eski sürüme döner)
· Fabrika sıfırlama düğmesi
· Donanım watchdog
```

**B1.3 — Sıfır dokunuşlu devreye alma (zero-touch provisioning)**

```
Neryth kutuyu göndermeden önce hazırlar:
  1. Cihaz seri no ↔ müşteri tesisi eşlemesi Neryth'te önceden yapılır
  2. Cihaz imajına tesise özel claim token gömülür
  3. Müşteri: elektrik + ethernet takar
  4. Cihaz açılır → DHCP → Neryth'e bağlanır → otomatik claim → keşif başlar
  5. Müşteriye e-posta: "Cihazınız bağlandı, 3 cihaz bulundu. İncelemek için tıklayın."

Müşterinin yaptığı: 2 kablo takmak.
```

**B1.4 — Fiziksel kurulum kılavuzu**

Resimli, dile bağımsız kurulum kartı (kutuda): DIN ray montajı, güç bağlantısı, ethernet, LED anlamları, QR kod → video.

**B1.5 — Uzaktan tanılama**

Cihaz sağlık telemetrisi kendisi hakkında: CPU, RAM, disk, sıcaklık, ağ kalitesi, tampon doluluk, agent sürümü, son hata. Bunlar da `MeasurementPoint` olarak modellenir — **kendi kendini izleyen sistem**.

### Veritabanı değişiklikleri
Yok — `TelemetrySource.kind = AGENT_HARDWARE`.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-B1-01` | Donanım | Güç kesintisi × 100 → dosya sistemi bozulmuyor | 100/100 açılış |
| `T-B1-02` | Donanım | -10°C ile +55°C çalışma | Kararlı |
| `T-B1-03` | Entegrasyon | Sıfır dokunuşlu claim — müşteri müdahalesi yok | Otomatik bağlandı |
| `T-B1-04` | Entegrasyon | OTA güncelleme başarısız → eski sürüme dönüş | Rollback çalıştı |
| `T-B1-05` | **Derleme** | **Salt-okunur zorlaması (KC-7) cihaz imajında da aktif** | Build assertion |
| `T-B1-06` | Dayanıklılık | 30 gün kesintisiz çalışma | Bellek sızıntısı yok |
| `T-B1-07` | Güvenlik | Fiziksel erişimle token çıkarılamıyor (şifreli depolama) | Şifreli |
| `T-B1-08` | Güvenlik | Cihaz hiçbir port dinlemiyor | 0 açık port |
| `T-B1-09` | Doğruluk | 7 gün sürekli, bilinen simülatör | ≥%99.5 |

### Doğruluk kontrolü
A4 ile aynı — kod aynı. Ek risk: donanım kararlılığı. `T-B1-06` ve `T-B1-09` bunu kapsar.

### Araştırma notları

> **🔬 R-41 — Edge cihaz RFQ ve tedarik**
> **Ajan:** manuel (Kaan) + `general-purpose`
> **Soru:** Revolution Pi CM5, Teltonika RUT956, Siemens IOT2050 için gerçek satın alma fiyatları (Türkiye/AB distribütörü), teslimat süresi, minimum sipariş adedi? Neryth logolu özelleştirme (white-label) mümkün mü?
> **Çıktı:** Fiyat/teslimat karşılaştırması + tedarikçi seçimi.

> **🔬 R-42 — A/B partition OTA güncelleme Raspberry Pi OS'ta**
> **Ajan:** `general-purpose`
> **Soru:** Raspberry Pi tabanlı cihazlarda güvenilir OTA için hangi araç? RAUC, SWUpdate, Mender, balena? Salt-okunur kök + overlay deseni nasıl kurulur? Açık kaynak/ücretsiz seçenekler?
> **Çıktı:** OTA mimarisi önerisi.

### Kabul kriterleri (DoD)
- [ ] Donanım seçildi, RFQ tamamlandı, 5 adet pilot cihaz temin edildi
- [ ] Golden image üretim hattı otomatik (CI'dan imaj çıkıyor)
- [ ] Sıfır dokunuşlu devreye alma çalışıyor
- [ ] OTA güncelleme + rollback çalışıyor
- [ ] `T-B1-01…09` tamamı yeşil
- [ ] A3 güvenlik + A5 production gate geçti

### Riskler
| Risk | Azaltma |
|---|---|
| Donanım tedarik gecikmesi | Erken RFQ; alternatif model hazır tutulur |
| OTA bozuk güncelleme cihazı tuğlalaştırır | A/B partition + watchdog + fabrika sıfırlama |

---

## B2 — Akım Kelepçesi ve Çalışma Saati Otomasyonu

**Amaç:** Hiçbir elektroniği olmayan makinelerde çalışma durumu ve çalışma saatini otomatikleştir.
**Ön koşul:** B1
**Donanım:** **Var** — CT akım kelepçesi (~$120 doğrulanmış: Shelly EM Gen3)
**Süre:** 2 hafta
**Sorumlu ajan:** A2 → gate A4

> **En yüksek yatırım getirisi olan donanım fazı.** Tek bir $120'lık cihaz, Neryth'in mevcut Running Hours modülünü tamamen otomatikleştirir.

### Adımlar

**B2.1 — Desteklenen cihazlar**

| Cihaz | Fiyat | Protokol | Not |
|---|---|---|---|
| Shelly EM Gen3 / Pro EM-50 | ~$120 | HTTP/MQTT (yerel) | Bulut zorunlu değil — yerel API |
| IoTaWatt (14 kanal) | ~$430 | HTTP (yerel, açık API) | Çok devreli panolar için |
| Genel Modbus enerji sayacı | değişken | Modbus TCP/RTU | A4 adaptörü kullanılır — yeni kod yok |

**B2.2 — Akımdan çalışma durumu çıkarımı**

```
Ham akım (A) → durum sınıflandırması

  akım < idleThreshold        →  KAPALI
  idleThreshold ≤ akım < runThreshold  →  RÖLANTİ/BOŞTA
  akım ≥ runThreshold         →  ÇALIŞIYOR

Eşikler baseline döneminde OTOMATİK öğrenilir:
  · 14 gün akım histogramı toplanır
  · İki/üç modlu dağılım tespit edilir (k-means veya basit histogram vadisi)
  · Eşikler vadilere yerleştirilir
  · Kullanıcıya önerilir → onaylar (KC-5 deseni)
```

**B2.3 — Çalışma saati birikimi**

```
ÇALIŞIYOR durumunda geçen süre → çalışma saati sayacı

  · Örnekleme aralığı bilinir (örn. 10 sn)
  · Her ÇALIŞIYOR örneği için aralık kadar süre eklenir
  · Kesinti olursa store-and-forward doldurur
  · Günlük olarak RunningHoursLog'a yazılır (mevcut tablo, mevcut PM akışı)
  · Part.currentRunningHours güncellenir
```

**B2.4 — Manuel sayaçla mutabakat**

Makinede fiziksel bir saat sayacı varsa:
```
· Ayda bir teknisyene sorulur: "Fiziksel sayaçta kaç saat yazıyor?"
· Sistem karşılaştırır → sapma %2'den fazlaysa eşikler yeniden kalibre edilir
· Bu, DAS Katman 4 (mutabakat) uygulamasıdır
```

### Veritabanı değişiklikleri
Yok.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-B2-01` | Birim | Eşik öğrenme — sentetik iki modlu histogram | Vadi doğru bulundu |
| `T-B2-02` | Birim | Çalışma saati birikimi — kesintili örnek dizisi | Toplam doğru |
| `T-B2-03` | Birim | Kesinti sırasında saat şişirilmiyor | Yalnızca gerçek örnekler |
| `T-B2-04` | Entegrasyon | `RunningHoursLog` ve `Part.currentRunningHours` güncelleniyor | Değerler doğru |
| `T-B2-05` | Entegrasyon | Mevcut PM tetikleyicisi otomatik saatle çalışıyor | WO oluştu |
| `T-B2-06` | **Doğruluk** | **30 gün, bilinen açma/kapama programı** | **Çalışma saati ±%0.5** |
| `T-B2-07` | Entegrasyon | Manuel mutabakat sapma tespit ediyor | Uyarı var |

> **`T-B2-06` bu fazın kabul testidir.** Bilinen bir zamanlayıcıya bağlı bir yük (örn. bir ısıtıcı) 30 gün boyunca programlı açılıp kapanır; sistem çalışma saatini ±%0.5 doğrulukla saymalıdır.

### Doğruluk kontrolü
Çalışma saati **TOTAL_INCREASING** olduğu için hata birikir. Bu yüzden hedef diğerlerinden sıkı: ±%0.5. Mutabakat (B2.4) sapmayı yakalar.

### Araştırma notları

> **🔬 R-43 — Akım imzasından makine durumu çıkarımı**
> **Ajan:** `general-purpose`
> **Soru:** Motor akımından "çalışıyor / rölanti / kapalı" ayrımı ne kadar güvenilir? Yıldız-üçgen yol verme, VFD ile sürülen motorlar, değişken yük durumunda eşik tabanlı yaklaşım yeterli mi? Sektörde (Amper, MachineMetrics) kullanılan yöntem nedir? Motor Current Signature Analysis (MCSA) literatürü ne diyor?
> **Çıktı:** Algoritma önerisi + sınırlamalar + hangi makine tiplerinde çalışmaz.
> **Bloklar:** B2.2

> **🔬 R-44 — Shelly cihazları yerel API ve bulut bağımsızlığı**
> **Ajan:** `general-purpose`
> **Soru:** Shelly EM Gen3 bulut olmadan tamamen yerel çalışabilir mi? Yerel HTTP/MQTT API dokümantasyonu? Endüstriyel ortamda (elektromanyetik gürültü, sıcaklık) güvenilirliği? Alternatif endüstriyel sınıf ucuz CT sensörleri?
> **Çıktı:** Cihaz uygunluk değerlendirmesi.

### Kabul kriterleri (DoD)
- [ ] En az 2 CT cihazı destekleniyor
- [ ] Eşik otomatik öğrenme çalışıyor, kullanıcı onaylıyor
- [ ] Çalışma saati mevcut PM akışına bağlanıyor
- [ ] `T-B2-06` 30 günlük testte ±%0.5
- [ ] A4 gate geçti

---

## B3 — Titreşim ve Sıcaklık Sensör Entegrasyonu

**Amaç:** Kestirimci bakımın fiziksel temelini kur — titreşim ve sıcaklık sensörleri.
**Ön koşul:** B1, B2
**Donanım:** **Var** — LoRaWAN titreşim+sıcaklık sensörü (~$220–500: Advantech WISE-2410)
**Süre:** 3 hafta
**Sorumlu ajan:** A2 + A1 (ISO 10816 uzmanlığı) → gate A4 + A5

### Adımlar

**B3.1 — Sensör ve gateway mimarisi**

```
Titreşim sensörü (LoRaWAN)  ──┐
Titreşim sensörü            ──┤
Sıcaklık sensörü            ──┼──►  LoRaWAN Gateway  ──►  Neryth Edge Agent  ──►  A3 ingest
Titreşim sensörü            ──┘      (~$300 tahmin)
```

> **Önemli:** WISE-2410 gibi sensörler RMS, peak, kurtosis, crest factor'ü **cihaz üzerinde** hesaplar. Ham dalga formu gönderilmez — bant genişliği ve pil ömrü için kritik. Bu, uydu bağlantılı gemide bile uygulanabilir kılar.

**B3.2 — ISO 10816-3 / 20816-3 zone sınıflandırması**

```
Makine sınıfı ve temel tipine göre eşik tablosu (mm/s RMS):

Sınıf I  (küçük makine, <15 kW)      A: <0.71  B: <1.8  C: <4.5  D: ≥4.5
Sınıf II (orta, 15–75 kW)            A: <1.12  B: <2.8  C: <7.1  D: ≥7.1
Sınıf III (büyük, rijit temel)       A: <1.8   B: <4.5  C: <11.2 D: ≥11.2
Sınıf IV (büyük, esnek temel)        A: <2.8   B: <7.1  C: <18.0 D: ≥18.0

Zone A/B → kabul edilebilir
Zone C   → uyarı (kısıtlı çalışma)
Zone D   → kritik (hasar riski)
```

Bu tablo `DeviceProfile` benzeri bir referans veri olarak sisteme gömülür; kullanıcı makine sınıfını seçer, eşikler otomatik gelir.

**B3.3 — Dürüst konumlandırma (KC benzeri kural)**

> **Ürün kuralı:** Titreşim özelliği **"tarama ve tetikleme"** olarak sunulur, **"teşhis"** olarak değil.
>
> UI'da açıkça yazar: *"ISO 10816 geniş bant ölçümü arıza varlığını gösterir, arıza tipini (rulman/hizasızlık/dengesizlik) belirlemez. Zone C/D durumunda spektral analiz için uzman değerlendirmesi önerilir."*

**B3.4 — Baseline ve trend**

- 14 gün baseline (F5 kuralı)
- Mutlak eşik (ISO 10816) **ve** göreli trend (baseline'a göre %X artış) birlikte değerlendirilir
- Trend alarmı mutlak eşikten önce tetiklenebilir — erken uyarının değeri burada

### Veritabanı değişiklikleri
Yok.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-B3-01` | Birim | ISO 10816 zone sınıflandırması — 4 sınıf × 4 zone | 16/16 doğru |
| `T-B3-02` | Birim | Trend alarmı — baseline'a göre %30 artış | Tetikleniyor |
| `T-B3-03` | Entegrasyon | LoRaWAN gateway'den veri akışı | Örnekler geliyor |
| `T-B3-04` | Entegrasyon | Sensör pil seviyesi düşük → bakım WO'su | WO oluştu |
| `T-B3-05` | Entegrasyon | Sensör 24 saat sessiz → "sensör çevrimdışı" alarmı | Alarm var |
| `T-B3-06` | UI | Teşhis uyarı metni görünür | Metin var |
| `T-B3-07` | Doğruluk | Bilinen titreşim kaynağına karşı ölçüm | Referansla ±%5 |

### Doğruluk kontrolü
Titreşim için tolerans daha geniş (±%5) — sensör montaj konumu ve yüzey durumu ölçümü etkiler. Bu, `MeasurementClass` bazlı farklılaştırılmış SLO gerektirir (F5.1'de öngörülmüştü).

### Araştırma notları

> **🔬 R-45 — LoRaWAN gateway ve ağ yönetimi**
> **Ajan:** `general-purpose`
> **Soru:** Kendi LoRaWAN ağını kurmak için ne gerekir? ChirpStack (açık kaynak LNS) edge cihazda çalışır mı? The Things Network kullanmak mantıklı mı yoksa özel ağ mı? Gateway maliyeti ve kapsama alanı gerçekte ne?
> **Çıktı:** LoRaWAN mimarisi + maliyet.

> **🔬 R-46 — Titreşim sensörü montaj kalitesi ve doğruluk**
> **Ajan:** `general-purpose`
> **Soru:** Titreşim sensörü montajı (mıknatıs / yapıştırıcı / vidalı) ölçüm doğruluğunu ne kadar etkiler? ISO 10816 hangi montajı şart koşuyor? Yanlış montaj nasıl tespit edilir (frekans tepkisinden anlaşılır mı)? Kurulum kılavuzunda ne vurgulanmalı?
> **Çıktı:** Montaj kılavuzu içeriği + doğruluk etkisi.

### Kabul kriterleri (DoD)
- [ ] LoRaWAN sensör verisi akıyor
- [ ] ISO 10816 zone sınıflandırması çalışıyor
- [ ] Trend + mutlak eşik birlikte değerlendiriliyor
- [ ] Dürüst konumlandırma metni UI'da
- [ ] `T-B3-01…07` tamamı yeşil
- [ ] A4 + A5 gate geçti

---

## B4 — Maritime Sertifikalı Gateway

**Amaç:** Gemiye fiziksel olarak kurulabilen, klas kuruluşu onaylı bir gateway ile denizcilik telemetrisini tamamla.
**Ön koşul:** A6, B1
**Donanım:** **Var** — IEC 60945 / IACS UR E10 sertifikalı denizcilik gateway'i
**Süre:** 3 hafta (+ sertifikasyon süresi)
**Sorumlu ajan:** A2 + A1 (denizcilik uyum) → gate A4 + A5

### Adımlar

**B4.1 — Sertifikasyon gereksinimi**

| Standart | Kapsam | Neryth'e etkisi |
|---|---|---|
| **IEC 60945** | Köprü/nav ekipmanı çevresel/EMC temel standardı | Genel endüstriyel gateway **yeterli değil** |
| **IACS UR E10** | Kontrol/izleme/alarm sistemi ekipman testi | DNV, ABS, BV, Lloyd's, RINA, ClassNK ortak |
| **IACS UR E26/E27** | Siber dayanıklılık — **1 Tem 2024 sonrası yeni inşa** | Mevcut gemi retrofit'i **muaf** |

> **Strateji kararı:** Kendi tip testimizi yaptırmak yerine **önceden sertifikalı donanım satın al.** Adaylar: Winmate, Impulse/Backplane, Robustel MG460 (DNV IEC 61162-460 sertifikalı — referans tasarım).

**B4.2 — Pilot stratejisi: mevcut gemi**

Pilot **mevcut** bir gemide yapılır. Gerekçe: IACS E26/E27 yalnızca 1 Tem 2024 sonrası sözleşmeli yeni inşa gemileri bağlar. Mevcut gemide bu uyum yükü yoktur.

**B4.3 — NMEA 2000 salt-okunur tap**

```
· USB-CAN veya izole CAN arayüzü ile mevcut N2K omurgasına dinleyici olarak bağlanma
· Adres talep edilmez (pasif dinleme) veya tek bir adres alınır
· ASLA PGN gönderilmez — KC-7'nin denizcilik uygulaması
· Bağlantı öncesi mevcut ağ trafiği kaydedilir (baseline), bağlantı sonrası
  karşılaştırılır — Neryth'in ağı bozmadığı kanıtlanır
```

**B4.4 — Zone/conduit dokümantasyonu**

IACS UR E27 için gereken (yeni inşa senaryosunda): zone/conduit diyagramı, gemi varlık envanteri, siber güvenlik tasarım tanımı, devreye alma test prosedürü. Bunlar A7.8'deki otomatik devreye alma PDF'inin denizcilik varyantı olarak üretilir.

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-B4-01` | Entegrasyon | N2K ağına bağlanma öncesi/sonrası trafik karşılaştırması | Fark yok |
| `T-B4-02` | Güvenlik | Cihaz hiç PGN göndermiyor | 0 gönderim |
| `T-B4-03` | Donanım | Titreşim/sıcaklık/EMC — sertifika belgeleri | Belge mevcut |
| `T-B4-04` | Entegrasyon | Uydu kesintisi 14 gün → tam replay | Veri kaybı yok |
| `T-B4-05` | Doküman | Zone/conduit PDF'i E27 gereksinimlerini karşılıyor | Kontrol listesi |

### Araştırma notları

> **🔬 R-47 — Sertifikalı denizcilik gateway tedarikçileri ve fiyatları**
> **Ajan:** `general-purpose` + RFQ
> **Soru:** IEC 60945 / IACS E10 sertifikalı, Linux çalıştırabilen, DIN ray veya panel montajlı gateway'ler hangileri? Fiyat aralığı? Teslimat süresi? Robustel MG460 fiyatı? Neryth agent'ı bu cihazlarda çalışır mı (mimari, RAM)?
> **Çıktı:** Tedarikçi listesi + fiyat + teknik uygunluk.

> **🔬 R-48 — Gemiye ekipman kurulumunun idari süreci**
> **Ajan:** `general-purpose`
> **Soru:** Mevcut bir ticari gemiye yeni bir izleme cihazı kurmak için ne gerekiyor? Klas kuruluşu bildirimi? Bayrak devleti onayı? Armatör/işletmeci onayı yeterli mi? Sörvey sırasında ne sorulur? Süreç ne kadar sürer?
> **Çıktı:** İdari süreç haritası + gereken belgeler.
> **Bloklar:** B4 pilot planlaması — **YÜKSEK ÖNCELİK**

### Kabul kriterleri (DoD)
- [ ] Sertifikalı donanım seçildi ve temin edildi
- [ ] N2K salt-okunur tap doğrulandı, ağ bozulmuyor
- [ ] 14 gün kesinti testi geçti
- [ ] Zone/conduit dokümantasyonu üretiliyor
- [ ] Mevcut gemide pilot kurulum tamamlandı
- [ ] A4 + A5 gate geçti

---

## B5 — Kestirimci Katman (ISO 13374)

**Amaç:** Toplanan veriyi arıza öngörüsüne çevir. ISO 13374 işlem hattı, dürüst konumlandırma, LLM açıklama katmanı.
**Ön koşul:** B3 (yeterli sensör verisi olmadan anlamsız)
**Donanım:** Yok (B3'ün verisini kullanır)
**Süre:** 4 hafta
**Sorumlu ajan:** A7 (`neryth-ai`) + A2 → gate A4 + A3 + A5

### Adımlar

**B5.1 — ISO 13374 işlem hattı**

```
DA  Data Acquisition       →  TelemetryReading (A3/A4)
DM  Data Manipulation      →  filtreleme, ölçekleme, TelemetryReadingRollup
SD  State Detection        →  eşik/zone sınıflandırma, anomali skoru
HA  Health Assessment      →  varlık sağlık skoru (0–100)
PA  Prognostics Assessment →  kalan ömür (RUL), arıza olasılığı
AG  Advisory Generation    →  öneri + otomatik iş emri
```

**B5.2 — Varlık sağlık skoru**

```
Sağlık Skoru = ağırlıklı bileşim:
  · Titreşim zone durumu          (ISO 10816)
  · Sıcaklık trend sapması
  · Çalışma saati / bakım aralığı oranı
  · Son 90 gün arıza sayısı (A1 verisi)
  · Veri kalitesi (DAS skoru — düşük kaliteli veri güveni düşürür)

Ağırlıklar sektör/ekipman sınıfına göre ayarlanabilir.
```

> **Kritik:** Veri kalitesi skoru bileşime dahildir. Kötü veriden yüksek güvenli tahmin üretmek yanıltıcıdır.

**B5.3 — TimescaleDB'ye geçiş (opsiyonel, R-05'e bağlı)**

Bu faza kadar düz Postgres partition kullanıldı. Veri hacmi gerektiriyorsa ve TSL onayı alındıysa hypertable'a geçilir:

```sql
SELECT create_hypertable('telemetry_readings','source_timestamp', migrate_data => true);
ALTER TABLE telemetry_readings SET (timescaledb.compress, ...);
SELECT add_compression_policy('telemetry_readings', INTERVAL '14 days');
```

> Geçiş **opsiyoneldir** — plan TSL onayına bağımlı değildir.

**B5.4 — LLM açıklama katmanı**

Alarm yorgunluğunun panzehiri (araştırmadaki en tutarlı bulgu):

```
"Bu alarm neden çıktı?" →
  RAG bağlamı: makine manueli (mevcut Document/DocumentEmbedding) +
               son 90 gün iş emri geçmişi +
               ilgili noktanın 30 günlük trendi +
               ISO 10816 zone açıklaması
  → Doğal dilde açıklama + önerilen ilk kontrol adımları

Amaç: "her uyarı küçük bir soruşturma" olmasını engellemek.
```

**B5.5 — RUL (kalan ömür) — kısıtlı kapsam**

> **Ürün kuralı:** RUL yalnızca **yeterli arıza geçmişi** olan varlık sınıflarında gösterilir. Eşik: aynı ekipman sınıfında ≥10 gözlemlenmiş arıza. Aksi hâlde RUL **hiç gösterilmez** — "veri yetersiz" denir.
>
> Gerekçe: iyi yönetilen tesislerde arıza geçmişi yoktur (araştırma bulgusu). Yetersiz veriden RUL üretmek güveni yok eder.

**B5.6 — Dürüst konumlandırma (tekrar)**

Kestirimci modülün her ekranında görünür:
- Model neye dayanıyor (hangi veri, kaç örnek)
- Güven seviyesi
- "Bu bir tarama aracıdır, uzman teşhisinin yerini almaz"

### Test modülleri

| ID | Tip | Ne test eder | Başarı kriteri |
|---|---|---|---|
| `T-B5-01` | Birim | Sağlık skoru bileşimi — bilinen girdilerle | Skor doğru |
| `T-B5-02` | Birim | Düşük veri kalitesi skoru düşürüyor | Etki var |
| `T-B5-03` | Birim | RUL yetersiz veride gösterilmiyor | null döner |
| `T-B5-04` | Entegrasyon | LLM açıklaması ilgili manuel bölümünü alıntılıyor | Kaynak var |
| `T-B5-05` | Güvenlik | RAG sorgusu facilityId ile filtreli | 0 çapraz |
| `T-B5-06` | Entegrasyon | TimescaleDB geçişi veri kaybı olmadan tamamlanıyor | Satır sayısı aynı |
| `T-B5-07` | Doğruluk | Geçmiş veriyle geriye dönük test (backtest) | Yanlış pozitif < %10 |
| `T-B5-08` | UI | Dürüst konumlandırma metni her ekranda | Metin var |

### Araştırma notları

> **🔬 R-49 — CMMS bağlamında kestirimci model seçimi**
> **Ajan:** `general-purpose` + A7
> **Soru:** Sınırlı veriyle (birkaç ay, az arıza) hangi yaklaşım gerçekçi: istatistiksel eşik + trend mi, klasik ML (izolasyon ormanı, tek sınıf SVM) mi, derin öğrenme mi? Endüstride küçük veriyle çalışan kanıtlanmış yöntemler? Weibull analizi CMMS'te uygulanabilir mi?
> **Çıktı:** Model stratejisi + veri gereksinimi eşikleri.

> **🔬 R-50 — Geriye dönük test (backtest) metodolojisi**
> **Ajan:** `general-purpose`
> **Soru:** Kestirimci bakım modelini geçmiş veriyle nasıl doğrularız? Hangi metrikler (precision/recall, lead time, yanlış alarm oranı)? Sektörde kabul gören değerlendirme çerçevesi var mı? Açık veri setleri (NASA C-MAPSS, CWRU) kalibrasyon için kullanılabilir mi?
> **Çıktı:** Backtest çerçevesi + hedef metrikler.
> **Bloklar:** T-B5-07

### Kabul kriterleri (DoD)
- [ ] ISO 13374 hattı uygulandı
- [ ] Sağlık skoru veri kalitesini hesaba katıyor
- [ ] RUL yalnızca yeterli veride gösteriliyor
- [ ] LLM açıklaması çalışıyor, kaynak alıntılıyor
- [ ] Backtest yanlış pozitif < %10
- [ ] Dürüst konumlandırma her ekranda
- [ ] A3 (OWASP LLM) + A4 + A5 gate geçti

---

# BÖLÜM C — KESİŞEN KONULAR

## 7. UI/UX Spesifikasyonu (kesişen)

A8 telemetri sayfalarını tanımladı. Bu bölüm **tüm fazlar için geçerli** UI kurallarını toplar.

### 7.1 Tasarım sistemi uyumu

- Mevcut Neryth tasarım sistemi (V6 Faz 3) kullanılır — yeni bileşen kütüphanesi getirilmez
- Beyaz etiket (white-label) desteklenir: `Company.primaryColor/secondaryColor/accentColor` telemetri grafiklerinde de geçerli
- Terminoloji: `Company.terminology` JSON'u telemetri metinlerinde de kullanılır (gemi → "Tesis" yerine "Gemi")

### 7.2 Mobil öncelikli kurallar

| Ekran | Mobil davranış |
|---|---|
| Telemetri genel bakış | Kartlar tek sütun, canlı değerler öncelikli |
| Nokta detayı | Grafik tam genişlik, dokunmatik zoom/pan, istatistikler altta |
| Devreye alma sihirbazı | **Mobil öncelikli tasarlanır** — teknisyen sahada telefonla yapar |
| Gösterge OCR (A2) | Tamamen mobil — kamera akışı, tek elle kullanım |
| Alarm onaylama | Tek dokunuş, offline kuyruk destekli |

### 7.3 Erişilebilirlik (WCAG 2.1 AA)

- Kontrast oranı ≥ 4.5:1 (metin), ≥ 3:1 (grafik öğeleri)
- Durum **asla yalnızca renkle** iletilmez — renk + ikon + metin
- Klavye ile tam gezinme, görünür odak halkası
- Grafiklerde ekran okuyucu için tablo alternatifi
- Dokunma hedefi ≥ 44×44 px

### 7.4 Yükleme ve hata durumları

| Durum | Davranış |
|---|---|
| İlk yükleme | Skeleton (spinner değil) |
| Canlı bağlantı kesildi | Uyarı bandı + son güncelleme zamanı, sayfa çalışmaya devam eder |
| Veri yok | Boş durum + eylem CTA'sı (A8.8) |
| Hata | Anlaşılır mesaj + "yeniden dene" + destek bağlantısı; teknik detay katlanabilir bölümde |

### 7.5 Yazım ve ton

- Türkçe birincil kalite dili; teknik terim gerektiğinde parantez içinde İngilizcesi
- Emir kipi değil, yönlendirici: "Doğrulamayı tamamlayın" değil "Doğrulamayı tamamla"
- Sayılar birimleriyle, ondalık ayırıcı yerele göre
- Belirsizlik gizlenmez: "Yaklaşık 412 saat (±%8)" gibi

---

## 8. Konsolide Test Stratejisi

### 8.1 Test piramidi

```
                    ┌──────────────┐
                    │  e2e (Playwright)  ~40 test
                    │  Kritik kullanıcı yolları
                ┌───┴──────────────┴───┐
                │  Entegrasyon         │  ~120 test
                │  API, DB, kuyruk, izolasyon
            ┌───┴──────────────────────┴───┐
            │  Birim (Vitest)              │  ~300 test
            │  Dönüşüm, kalite, formül, RBAC
            └──────────────────────────────┘

        + Yük (k6)          ~8 senaryo
        + Doğruluk (özel)   ~10 uzun süreli test
        + Görsel regresyon  ~25 anlık görüntü
```

### 8.2 Doğruluk testleri (özel kategori — %99.5 kanıtı)

| Test | Faz | Süre | Hedef |
|---|---|---|---|
| `T-F5-11` Altın veri seti | F5 | Dakikalar | ≥%99.5 |
| `T-F5-12` Bozuk veri seti | F5 | Dakikalar | FAIL raporlanır |
| `T-A2-06` OCR gerçek fotoğraf seti | A2 | Dakikalar | ≥%95 |
| `T-A3-14` Ingest completeness | A3 | Saatler | %100 |
| `T-A4-15` 72 saat agent dayanıklılık | A4 | 3 gün | ≥%99.5 |
| `T-A6-10` 72 saat Signal K | A6 | 3 gün | ≥%99.5 |
| `T-B1-09` 7 gün donanım agent | B1 | 7 gün | ≥%99.5 |
| `T-B2-06` 30 gün çalışma saati | B2 | 30 gün | ±%0.5 |
| `T-B5-07` Kestirimci backtest | B5 | Saatler | Yanlış pozitif <%10 |

> **Uzun süreli testler CI'da çalışmaz** — ayrı bir "dayanıklılık ortamı"nda (staging) sürekli koşar ve sonuçları haftalık raporlanır.

### 8.3 Güvenlik test seti (her PR'da)

`T-F3-01` … `T-F3-13` + `T-A7-06/07` + `T-A8-17` — **kiracı izolasyonu testleri her PR'da çalışır**, nightly'ye bırakılmaz.

### 8.4 Yük testleri (k6, `stress-test/` klasörü)

| Senaryo | Hedef |
|---|---|
| Ingest 1.000 örnek/sn, 10 dk | p95 < 200 ms, 0 kayıp |
| 50 eşzamanlı kaynak | 0 çapraz sızıntı |
| Dashboard 100 eşzamanlı kullanıcı | p95 < 1 sn |
| 500 nokta canlı akış | WebSocket kararlı |
| Kalite raporu 1M okuma/gün | < 10 dk |

### 8.5 Regresyon koruması

- **Şema hash testi** (`T-F1-02`): dokunma listesi ihlali PR'da yakalanır
- **Salt-okunur build assertion** (`T-A4-05`, `T-B1-05`): yazma sembolü bundle'da olamaz
- **Görsel regresyon**: dashboard ekranları anlık görüntü karşılaştırması
- **Bundle boyutu bütçesi**: kapalı modül kodu bundle'a sızarsa test kırılır (R-10)

---

## 9. Araştırma Notları Dizini

Toplam **50 araştırma notu**. Her biri bir ajan görevidir. Öncelik sırasına göre:

### 9.1 Bloklayıcı (fazlar başlamadan yapılmalı)

| ID | Konu | Faz | Ajan |
|---|---|---|---|
| **R-06** | RLS + Prisma connection pooling güvenli deseni | F3 | general-purpose |
| **R-01** | Mevcut SensorReading kod bağımlılıkları | F1 | Explore |
| **R-04** | Prisma partitioned table desteği | F2 | general-purpose |
| **R-20** | MQTT broker mimarisi ve auth | A3 | general-purpose |
| **R-26** | Ağ taramasının OT güvenlik riskleri | A4 | general-purpose + A3 |
| **R-17** | Analog kadran vision model performansı | A2 | general-purpose |
| **R-32** | Ticari gemide PC/Signal K yaygınlığı | A6 | general-purpose + saha |
| **R-34** | Cihaz profil verisi kaynakları | A7 | general-purpose |
| **R-24** | Node agent tek dosya paketleme | A4 | general-purpose |
| **R-28** | OEM API erişim koşulları | A5 | general-purpose |
| **R-51** | Eski PLC ailelerinden veri çekme + uyumluluk matrisi | B0 | general-purpose |

### 9.2 Yüksek öncelik

| ID | Konu | Faz |
|---|---|---|
| R-11 | Sektörde doğruluk SLO tanımları | F5 |
| R-31 | Signal K tam birim tablosu | A6 |
| R-15 | MTBF hesabında çalışma süresi tanımı | A1 |
| R-08 | Cihaz token: bcrypt vs HMAC | F3 |
| R-48 | Gemiye ekipman kurulumu idari süreci | B4 |
| R-36 | Rakip kurulum UX kıyaslaması | A7 |
| R-43 | Akım imzasından durum çıkarımı | B2 |
| R-52 | PLC'ye haberleşme kartı eklemenin gerçek riskleri | B0 |

### 9.3 Orta öncelik

R-02, R-03, R-05, R-07, R-09, R-10, R-12, R-13, R-14, R-16, R-18, R-19, R-21, R-22, R-23, R-25, R-27, R-29, R-30, R-33, R-35, R-38, R-39, R-40, R-41, R-42, R-44, R-45, R-46, R-47, R-49, R-50, R-53, R-54

**Toplam: 54 araştırma notu.**

### 9.4 Araştırma ajanı gönderme şablonu

```
Agent(
  subagent_type: "general-purpose",
  model: "sonnet",
  description: "R-XX araştırması",
  prompt: """
    Neryth CMMS V8 Telemetri planı için R-XX araştırması.

    BAĞLAM: [plandan ilgili bölüm]
    STACK: Node 22 / Express 4 / Prisma 5 / PostgreSQL 16 + pgvector / Redis / BullMQ / React 18 + Vite

    SORU: [notun sorusu]

    ÇIKTI: [notun çıktı beklentisi]

    Yapılandırılmış markdown, tüm kaynak URL'leri, belirsizlikleri açıkça işaretle.
    Satıcı pazarlaması ile bağımsız kanıtı ayır.
  """
)
```

---

## 10. Branch ve Git Stratejisi

> **Bu plan aşamasında branch AÇILMAZ.** Aşağıdaki strateji, plan onaylandıktan sonra uygulanır.

### 10.1 Branch yapısı

```
main
 └── server_switch              (mevcut aktif branch)
      └── v8-telemetry          ← ANA GELİŞTİRME BRANCH'İ (buradan açılır)
           ├── v8/f1-schema-analysis
           ├── v8/f2-database-design
           ├── v8/f3-security-isolation
           ├── v8/f4-module-gating
           ├── v8/f5-das-framework
           ├── v8/a1-derived-intelligence
           ├── v8/a2-vision-ocr
           ├── v8/a3-ingest-contract
           ├── v8/a4-software-connector
           ├── v8/a5-oem-telematics
           ├── v8/a6-maritime-software
           ├── v8/a7-commissioning-ux
           ├── v8/a8-telemetry-dashboard
           ├── v8/b0-access-layer-advisory
           ├── v8/b1-edge-device
           ├── v8/b2-current-clamp
           ├── v8/b3-vibration-sensors
           ├── v8/b4-maritime-gateway
           └── v8/b5-predictive-layer
```

### 10.2 Kurallar

| Kural | Detay |
|---|---|
| Faz branch'i → `v8-telemetry`'ye merge | Doğrudan `main`'e **asla** |
| `v8-telemetry` → `main` | Yalnızca Track A tamamlandığında, A5 production gate sonrası |
| Her faz branch'i tek faz | Karışık faz PR'ı reddedilir |
| Migration'lar sıralı | İki faz aynı anda migration üretemez — `v8-telemetry` üzerinde sıraya girer |
| Commit mesajı | `feat(telemetry-a3): ingest REST endpoint` — faz kimliği zorunlu |
| Merge öncesi | `npx tsc --noEmit` (backend+frontend) + `npx vitest run` + ilgili faz testleri yeşil |
| Gate | A4 (`fixer-control`) onayı olmadan merge yok |

### 10.3 Migration çakışma önleme

Aynı anda birden fazla faz geliştiriliyorsa:
```
1. Migration üretmeden önce v8-telemetry'den rebase yap
2. Migration zaman damgası çakışıyorsa yeniden üret
3. Migration sırası v8-telemetry üzerinde lineer olmalı
4. prisma migrate diff ile v8-telemetry ↔ faz branch'i karşılaştırılır
```

### 10.4 Geri alma planı

Her faz için:
- Migration `down.sql` hazır
- Özellik bayrağı (`Company.features.telemetry`) ile kapatılabilir
- Kapatma **veri silmez** — yeniden açılınca kaldığı yerden devam

---

## 11. Faz Bağımlılık Grafiği ve Takvim

### 11.1 Bağımlılık grafiği

```
F1 ──► F2 ──► F3 ──► F4
        │       │
        └──► F5 ┘
              │
    ┌─────────┼──────────┬─────────┐
    ▼         ▼          ▼         ▼
   A1        A2         A3        (A8 kısmen)
                         │
              ┌──────────┼──────────┐
              ▼          ▼          ▼
             A4         A5         (A8)
              │
        ┌─────┼─────┐
        ▼     ▼     ▼
       A6    A7    A8
              │
        ══════╪══════  TRACK GEÇİŞ KAPISI (3.3)
              │
        ┌─────┴─────┐
        ▼           ▼
       B0          B1        (paralel — B0 donanım satmaz,
        │           │          B1 Neryth kutusu; bağımsız)
        │     ┌─────┼─────┐
        │     ▼     ▼     ▼
        │    B2    B3    B4
        │           │
        └───────────┼──────► B5
                    ▼
```

### 11.2 Paralelleştirilebilir fazlar

| Grup | Fazlar | Not |
|---|---|---|
| Paralel 1 | A1, A2 | Birbirinden bağımsız, F5 sonrası |
| Paralel 2 | A5, A6 | Her ikisi de A3/A4 üzerine, birbirine bağımlı değil |
| Paralel 3 | **B0, B1** | B0 harici gateway danışmanlığı, B1 Neryth kutusu — bağımsız |
| Paralel 4 | B2, B3, B4 | B1 sonrası bağımsız |
| **Paralel değil** | F1→F2→F3→F4, A3→A4, A7→B0, B3→B5 | Sıralı zorunlu |

### 11.3 Takvim (tek geliştirici + ajan hiyerarşisi)

```
Hafta   1  2  3  4  5  6  7  8  9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24
F1      ██
F2         ████
F3             ████
F4                 ██
F5                 ████
A1                     ████████
A2                     ████████        (paralel)
A3                             ██████████
A4                                     ████████████████
A5                                                 ██████     (paralel)
A6                                                 ██████████ (paralel)
A7                                                         ████████████
A8                                                                 ██████████

── TRACK GEÇİŞ KAPISI ── (hafta ~24, + pilot doğrulama süresi)

B0                                                                         ████████         (paralel)
B1                                                                         ████████████████
B2                                                                                 ████████
B3                                                                                 ████████████
B4                                                                                 ████████████
B5                                                                                         ████████████████
```

**Kritik yol:** F1→F2→F3→F5→A3→A4→A7→A8 ≈ 20 hafta
**İlk satılabilir çıktı:** F fazları + A1 + A3 ≈ **hafta 9**

---

## 12. Riskler (konsolide)

| # | Risk | Olasılık | Etki | Faz | Azaltma |
|---|---|---|---|---|---|
| RK-1 | RLS + connection pooling yanlış kurulur, güvenlik yanılsaması | Yüksek | **Kritik** | F3 | R-06 zorunlu ön araştırma; `SET LOCAL` transaction içinde; T-F3-02 |
| RK-2 | Ağ taraması müşteri OT cihazını bozar | Orta | **Kritik** | A4 | R-26; tarama varsayılan KAPALI, açık onay, yavaş profil |
| RK-3 | %99.5 hedefi gerçekçi çıkmaz | Orta | Yüksek | F5 | T-F5-11 erken; hedef değil **mimari** düzeltilir; son çare sınıf bazlı SLO |
| RK-4 | Prisma partitioned table uyumsuz | Orta | Yüksek | F2 | R-04; raw migration + repository yaklaşımı hazır |
| RK-5 | 50 cihaz profili toplamak uzar | Orta-Yüksek | Orta | A7 | v1'de 20 profil yeterli; sürekli genişletme |
| RK-6 | Analog kadran OCR doğruluğu düşük | Orta-Yüksek | Orta | A2 | R-17; kapsam dijital ekran + mekanik sayaçla sınırlanabilir |
| RK-7 | Ticari gemide agent çalıştıracak PC yok | Yüksek | Orta | A6 | R-32; A6 kapsamı daralır, ilgili kısım B4'e taşınır |
| RK-8 | OEM API erişimi ücretli/zor | Orta-Yüksek | Düşük | A5 | R-28; faz ertelenebilir, diğerlerini bloklamaz |
| RK-9 | Pilot cehennemi — pilot ürüne dönüşmez | Yüksek | **Kritik** | tümü | A3 (genelleşmiş sözleşme) önce; müşteriye özel kod yasak |
| RK-10 | Alarm yorgunluğu ürünü öldürür | Yüksek | **Kritik** | F5, A8 | Baseline kapısı KC-6, iki seviye eşik, debounce, ISA-18.2 flood |
| RK-11 | AI eşleme yanlış bağlar → yanlış WO | Orta | **Kritik** | A7 | KC-5 insan onayı; T-A7-06 |
| RK-12 | Mevcut şema kırılır | Düşük | **Kritik** | F1, F2 | Dokunma listesi + şema hash testi + üretim provası |
| RK-13 | TimescaleDB TSL lisansı sorun çıkarır | Düşük | Orta | B5 | Düz partition ile başlanıyor — plan lisansa bağımlı değil |
| RK-14 | Denizcilik sertifikasyon maliyeti | Orta | Yüksek | B4 | Önceden sertifikalı donanım al; pilot mevcut gemide |
| RK-15 | Retrofit işçilik maliyeti tahminin 2×'i | Orta | Orta | B2, B3 | Kurulum ayrı faturalanır; ilk 3 kurulumdan sonra model güncellenir |
| RK-16 | Modül bayrakları tip güvensiz, sessiz kapanma | Orta | Orta | F4 | Zod şeması + T-F4-01 |
| RK-17 | Signal K birim dönüşüm hatası | Orta | Yüksek | A6 | T-A6-02 + plausibleMin/Max ikinci savunma |
| RK-18 | 15 dk kurulum hedefi tutmaz | Orta | Düşük | A7 | R-36 ile kalibre; hedef revize edilir ve belgelenir |
| RK-19 | **Neryth farkında olmadan donanım tedarikçisine dönüşür** — stok, garanti, RMA, montaj sorumluluğu SaaS marjını yer | **Orta** | **Yüksek** | B0 | İlke 6 + KC-10 + `T-B0-06`; UI'da satın alma akışı yasak; partner yönlendirme tek yol |
| RK-20 | Yanlış haberleşme modülü önerisi → başarısız kurulum, güven kaybı | Orta | Yüksek | B0 | R-51 doğrulanmış matris; doğrulanmamış satırlar etiketli; öneri doğruluk oranı ≥%90 ölçülür |
| RK-21 | Basamak 6 (PLC kartı) gereksiz yere önerilir → müşteride üretim duruşu ve gereksiz maliyet | Orta | **Yüksek** | B0, A7 | KC-9 zorunlu kapısı (`T-A7-16`, `T-B0-04`); Basamak 5 alternatifi her zaman gösterilir |
| RK-22 | KC-9 uyarı metni abartılı → müşteri gereksiz yere vazgeçer | Orta | Orta | B0 | R-52 ile metin gerçek risklere göre kalibre edilir |

---

## 13. Kabul Kriterleri Özeti

### 13.1 Track A tamamlanma kriterleri

- [ ] F1–F5 ve A1–A8 fazlarının tümü kendi DoD'lerini karşıladı
- [ ] Mevcut şemada **0 kırıcı değişiklik** (şema hash testi kanıtı)
- [ ] Track A'da 13 yeni tablo, 9 yeni enum, 1 additive enum değeri — bütçe içinde
      (Track B'de B0 ile `MachineAccessAssessment` eklenince toplam **14 tablo**)
- [ ] **Erişilebilirlik Sınıfı (Bölüm 3.4) her makineye atanıyor** — Track A'da bile,
      çünkü hangi makinenin donanımsız bağlanabileceğini bu belirler
- [ ] Kiracı/tesis izolasyonu: 13 güvenlik testi + 1 e2e testi yeşil
- [ ] **DAS 30 gün boyunca ≥%99.5 raporladı** (en az 2 gerçek tesiste)
- [ ] Kurulum: teknik olmayan kullanıcı ≥4/5 başarı, < 15 dk (veya R-36 ile revize edilmiş hedef)
- [ ] Kapalı modüller: navigasyon yok, route yok, API 403, bundle'da kod yok
- [ ] Telemetri dashboard'u WCAG 2.1 AA, 11 dil, mobil uyumlu
- [ ] k6 yük testleri geçti
- [ ] A4 (`fixer-control`) tüm fazlarda geçti
- [ ] A5 (`neryth-tester`) production gate geçti
- [ ] A0 (`neryth-pm`) ship kararı verdi

### 13.2 Track B başlama kriterleri
Bölüm 3.3'teki 4 koşul.

### 13.3 Ölçülebilir başarı göstergeleri

| Gösterge | Hedef | Ölçüm |
|---|---|---|
| Veri doğruluğu (tesis skoru) | ≥ %99.5 | `TelemetryQualityReport` günlük |
| Ingest completeness (Neryth tarafı) | %100 | `T-A3-14` |
| Kurulum süresi | < 15 dk | `T-A7-11` |
| Kurulum başarı oranı (yardımsız) | ≥ %80 | `T-A7-12` |
| Doğrulanmış nokta oranı | %100 | `commissionedAt != null` / toplam |
| Kiracı sızıntısı | 0 | Güvenlik test seti |
| Alarm/gün/tesis (yorgunluk göstergesi) | < 10 | Üretim telemetrisi |
| Yanlış pozitif alarm oranı | < %10 | Kullanıcı geri bildirimi + `T-B5-07` |
| Mevcut şemada kırıcı değişiklik | 0 | Şema hash testi |
| **Basamak 1–2 makine oranı** (donanımsız bağlanabilen) | ölçülür, hedef yok | `MachineAccessAssessment` — pazar gerçeğini gösterir |
| **Donanım önerisi doğruluk oranı** | ≥ %90 | Kurulumu başarılı öneri / toplam öneri (B0) |
| **Gereksiz Basamak 6 önerisi** | 0 | KC-9 kapısı — Basamak 5 yeterliyken 6 önerilmemeli |
| **Neryth'in sattığı donanım** | **0 kalem** | KC-10 — ticari denetim |

---

## 14. Sonraki Adımlar

1. **Bu planı oku ve onayla / revize et** (Kaan)
2. **Bloklayıcı 11 araştırma notunu ajanlara gönder** (Bölüm 9.1) — F fazları başlamadan
   · Bunlardan **R-51** (eski PLC uyumluluk matrisi) B0'ı bloklar ama Track A'yı bloklamaz —
     paralel başlatılabilir ve pilot satış görüşmelerinde hemen işe yarar
3. **Pilot müşteri seç**: 1 fabrika (Modbus/OPC UA erişimli) + 1 **mevcut** gemi
   · Pilot seçerken **Erişim Merdiveni Basamak 1–2'de** yeterli makinesi olan tesisi tercih et —
     donanım tedariki pilotu geciktirmesin
4. **`v8-telemetry` branch'ini aç** (`server_switch`'ten)
5. **F1'i başlat** — A1 (`neryth-analyst`) ile şema çakışma analizi

---

*Doküman: `docs/plans/Neryth_Telemetry_Master_Plan.md` · Sürüm 1.1 · 10 Ağustos 2026*
*İlgili: `docs/plans/NERYTH_TELEMETRY_MASTER_PLAN_V8.html` (araştırma raporu, 160+ kaynak)*


