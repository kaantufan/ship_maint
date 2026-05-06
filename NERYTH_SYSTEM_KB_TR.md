# Neryth Sistem Kılavuzu (Master, Türkçe)

> Bu dosya `system_kb` namespace'i için master içeriktir. Her H1 bölüm bağımsız bir `SystemKbDocument` olarak ingestion'a girer. Her H2 bağımsız chunk olur. Frontmatter ingestion script'i tarafından okunur.

---

# Part 1 — Sistem Rehberi

---

```yaml
slug: welcome
title: Neryth'e Hoş Geldiniz
part: SYSTEM
version: 4.0.0
```

# 00. Neryth'e Hoş Geldiniz

## Neryth Nedir

Neryth, çoklu sektörü destekleyen bir bakım ve operasyon platformudur (CMMS — Computerized Maintenance Management System). Tek bir hesapla şirketinizin tüm tesislerini, ekipmanlarını, iş emirlerini, önleyici bakım programlarını, stoklarını ve sertifika takibini yönetebilirsiniz. Neryth, gemilerden uçaklara, fabrikadan inşaat şantiyesine, telekom kulesinden tarım traktörüne kadar 11 sektörün özel ihtiyaçlarına uyacak şekilde tesis başına özelleştirilebilir.

Neryth tamamen yazılım çözümüdür: sensör, IoT cihazı veya donanım kurulumu gerektirmez. Tüm fiziksel veriler (çalışma saati, kilometre, sıcaklık, yağ seviyesi gibi) saha personeli tarafından mobil veya web arayüzünden manuel olarak girilir. Bu yaklaşım, küçük ekiplerin de büyük operatörlerin sahip olduğu bakım disiplinini düşük maliyetle uygulamasına olanak verir.

## Neryth Kimler İçin

Neryth dört tipik kullanıcı profili için tasarlandı:

**Operasyon yöneticileri ve filo sahipleri** — birden fazla tesisi, gemiyi, hattı veya sahayı tek panodan yönetip KPI'ları (MTBF, MTTR, schedule compliance, downtime) görmek isteyenler.

**Bakım planlayıcıları** — önleyici bakım programları kurmak, iş emirlerini sıraya koymak, parça stoğunu takip etmek ve teknisyen kapasitesini optimize etmek isteyenler.

**Teknisyenler ve saha ekipleri** — telefonundan iş emri almak, fotoğraf yüklemek, checklist doldurmak, çalışma saati girişi yapmak ve harcanan parçayı kayıt altına almak isteyenler.

**Talep gönderenler (Requester)** — operatör, kullanıcı veya müşteri tarafında olup arıza ihbarında bulunan ve durumunu takip etmek isteyen kişiler.

## Neryth Ne Yapar (Yetenek Özeti)

Çekirdek modüller her sektörde aynı şekilde çalışır: kullanıcı yönetimi, çoklu tesis hiyerarşisi, iş emri yaşam döngüsü, önleyici bakım takvimi, dinamik checklist'ler, SLA ve eskalasyon, parça stoğu ve BOM, çalışma saati / kilometre takibi, doküman ve manuel arşivi, raporlar.

Sektöre özel modüller tesis bazında devreye alınır: denizcilikte gemi sertifikaları ve klas kuralları, havacılıkta MEL ve A/B/C/D check planları, üretimde OEE hesabı ve hat tabanlı downtime, enerjide trafo ve türbin kondisyon takibi.

Yapay zeka katmanı üç asistan sunar: yardım asistanı (Neryth'in nasıl kullanılacağına dair sorular), manuel asistanı (kullanıcının yüklediği teknik dokümanlardan cevap), bakım asistanı (geçmiş iş emirleri ve çalışma saati verilerinden öngörü). Tüm asistanlar manueller boş kalsa bile bu kılavuzdan cevap üretebilir.

## Bu Kılavuz Nasıl Kullanılır

Bu doküman dört ana bölümden oluşur. **Sistem Rehberi** Neryth'i kullanmaya yeni başlayan herkes için: sayfa sayfa nereye tıklanır, hangi ayar nerededir, hangi rol ne yapabilir. **Sektör Rehberi** her sektörün kendine özgü iş akışlarını anlatır — sadece sizinle ilgili bölümü okumanız yeterli. **Bakım Best Practices** CMMS olgunluk modeli, KPI'lar, planlama disiplini gibi metodolojik konuları kapsar. **Troubleshooting** sık karşılaşılan hata mesajları ve "bunu nasıl yapacağım" tipi pratik soruları yanıtlar.

Bir konuyu ararken Neryth içindeki AI asistana sormak en hızlı yoldur — bu kılavuzun tamamı asistanın bilgi tabanına yüklüdür ve sektör + rol bağlamınıza göre uygun cevabı üretir.

---

```yaml
slug: first-setup
title: İlk Kurulum ve Onboarding
part: SYSTEM
version: 4.0.0
```

# 01. İlk Kurulum ve Onboarding

## Hesap Oluşturma

Neryth'e ilk girişi yapan kişi otomatik olarak şirketin **ADMIN** rolünü alır. `https://app.neryth.com/register` adresinden bilgileri girip şirketinizi oluşturursunuz: şirket adı, ana iletişim e-postası, varsayılan dil, sektör tercihi (bu sadece ilk varsayılan, her tesise farklı sektör atayabilirsiniz). E-posta doğrulaması zorunludur — gelen kutusuna düşen aktivasyon bağlantısına 24 saat içinde tıklayın.

Şirket hesabı oluştuğunda Neryth size benzersiz bir alt alan adı atar: `{şirket-slug}.app.neryth.com`. Tüm ekibiniz, davet etmek istediğiniz herkes bu alt alan adı üzerinden giriş yapar. Alt alan adı sonradan **Settings → Company** menüsünden değiştirilebilir ama eski URL'ler kırılır, dikkatli olun.

## İlk Tesis (Facility) Oluşturma

Onboarding sihirbazı sizi adım adım ilk tesisi oluşturmaya yönlendirir. Tesis, Neryth'te bakım faaliyetinizin temel kapsayıcısıdır: bir gemi, bir fabrika, bir bina, bir saha veya bir filo bölgesi olabilir. Birden fazla tesisi olan şirketler her tesisi ayrı ayrı oluşturur — Neryth her tesise farklı sektör atayabildiği için bir denizcilik şirketi karadaki ofisini "Tesis Yönetimi" sektörüyle, gemilerini "Denizcilik" sektörüyle yönetebilir.

İlk tesiste girmeniz gereken alanlar: tesis adı, sektör (11 seçenek), zaman dilimi, varsayılan para birimi, fiziksel konum (opsiyonel, harita üzerinden seçilir). Tesis oluşturulduktan sonra sektöre göre uygun modüller otomatik etkinleştirilir — denizcilik seçtiyseniz "Sertifikalar" ve "Klas Kuralları" görünür, üretim seçtiyseniz "OEE" ve "Hat Yönetimi" görünür.

## Ekibi Davet Etme

Tesis hazır olduğunda **Personnel → Davet Et** menüsünden ekibinizi sisteme dahil edersiniz. Her davet için bir e-posta adresi, atanacak rol (6 seçenek) ve kullanıcının erişebileceği tesis(ler)i belirlersiniz. Davet e-postası 7 gün geçerlidir, kullanıcı kabul edip şifre belirler.

Çalışan birden fazla tesise atanabilir — örneğin bir bakım yöneticisi hem fabrika hem depo tesisine erişimi olabilir. Roller tesisten tesise farklılaşabilir: Tesis A'da MANAGER, Tesis B'de TECHNICIAN olarak çalışabilir.

## İlk Verilerin Yüklenmesi

İlk gün içinde yapmanız önerilen üç hazırlık var. Birincisi, ekipman/varlık (asset) listenizi sisteme alın — Settings → Imports → Assets menüsünden CSV import edebilir veya Fleet/Sites menüsünden tek tek ekleyebilirsiniz. İkincisi, parça stoğunuzun başlangıç sayımını yapıp Inventory'ye girin. Üçüncüsü, varsa kullanıcı manuallerinizi (PDF, Word, Excel) Manuals menüsünden yükleyin — Neryth bunları işleyip RAG asistanın bilgi tabanına ekler.

Bu üç adımdan sonra ilk önleyici bakım programlarını oluşturabilir, ilk iş emirlerini sıraya koyabilir, raporları takip etmeye başlayabilirsiniz. Çoğu şirket Neryth'i 1-2 hafta içinde günlük operasyon ritmine alır.

## Onboarding Checklist'i

Dashboard'unuzun üst kısmındaki "Setup Checklist" kartı kurulumun ne kadarını tamamladığınızı gösterir. Tipik kontrol noktaları: ilk tesis oluşturuldu, ilk varlık eklendi, ilk PM programı tanımlandı, ilk teknisyen davet edildi, ilk parça stoğu girildi, ilk manuel yüklendi. Tüm adımlar tamamlanınca checklist kaybolur ve standart dashboard görünümü gelir.

---

```yaml
slug: ui-tour
title: Kullanıcı Arayüzü Turu
part: SYSTEM
version: 4.0.0
```

# 02. Kullanıcı Arayüzü Turu

## Genel Yerleşim

Neryth'in arayüzü üç ana bölgeden oluşur: solda **sidebar** (ana navigasyon), üstte **header** (arama, bildirimler, kullanıcı menüsü), ortada **content area** (sayfanın kendisi). Yan menü 8 ana grup içerir ve her grupta alt sayfalar bulunur. Header, herhangi bir sayfada sabit kalır — bildirimler ve hesap yönetimi her zaman tek tıkla erişilebilir.

Açık ve koyu tema desteklenir — sağ üstteki avatar menüsünden tema değiştirilebilir. Varsayılan açık temadır, sistem tercihi ayarına göre otomatik açılış da seçilebilir.

## Sol Menü (Sidebar)

V6 ile sidebar 8 ana gruba indirgendi: **Ana Sayfa** (dashboard), **Tesisler**, **Filo & Sahalar**, **Bakım** (Work Orders + PM + Checklist), **Stok**, **Personel**, **Raporlar**, **Ayarlar**. Çok kullanılmayan modüller ana grupların alt-tab'larında konumlanır. Örneğin SLA, Bakım grubunun alt-tab'ında; Sertifikalar, Tesisler grubunun alt-tab'ında.

Sidebar daraltılabilir — küçük ekranda veya odaklı çalışmada simgelerle kompakt görünüm tercih edebilirsiniz. Mobil ve tablet ekranlarda sidebar bottom-tab şeklinde dönüşür, parmak erişimi optimize edilir.

## Üst Bar (Header)

Header'da soldan sağa şu öğeler bulunur: hızlı arama (Ctrl+K kısayolu), tesis seçici (birden fazla tesisinizde geziniyorsanız), bildirim çanı, dil seçici (6 aktif dil), tema değiştirici, kullanıcı avatarı.

**Hızlı arama** Neryth'in en güçlü navigasyon aracıdır. Ctrl+K (Mac'te Cmd+K) ile her yerden açılır. İçinde tesis adları, varlık kodları, iş emri numaraları, parça kodları, kullanıcı isimleri, hatta menü sayfaları aranabilir. Bir iş emrine "WO-1234" yazıp doğrudan gitmek mouse ile menüleri dolaşmaktan çok daha hızlıdır. Power user'lar Neryth'in %80'ini Ctrl+K üzerinden kullanır.

## Pano (Dashboard)

Ana sayfa, rolünüze ve tesis sektörünüze göre kişiselleştirilmiş bir özet sunar. Standart bileşenler: günün açık iş emirleri, takvim (önümüzdeki 7 gün PM ve sertifika sona erme tarihleri), kritik KPI kartları (MTBF, açık WO sayısı, geciken WO sayısı, stok altında parça sayısı), son aktiviteler, hızlı eylem butonları (yeni iş emri, yeni parça çağrısı, yeni arıza ihbarı).

Yöneticiler için ek widget'lar: kapasite kullanımı, ekip wrench-time, bütçe/maliyet özeti. Teknisyenler için sade görünüm: bana atanan WO'lar, bugünkü işler, eksik checklist'ler.

## Klavye Kısayolları

Neryth power-user kullanımı için zengin kısayol seti sunar. **Ctrl+K** komut paleti açar. **G+W** Work Orders sayfasına gider, **G+F** Facilities, **G+P** Parts, **G+R** Reports. Liste sayfalarında **N** yeni öğe oluştur, **F** filtreleri açar, **/** arama kutusuna odaklanır. Detay sayfalarında **E** edit moduna geçer, **Esc** modal kapatır. Ayarlar → Klavye Kısayolları menüsünde tam liste bulunur ve özelleştirilebilir.

---

```yaml
slug: roles-permissions
title: Roller ve İzinler
part: SYSTEM
version: 4.0.0
```

# 03. Roller ve İzinler

## Altı Rol — RBAC Modeli

Neryth, hiyerarşik 6 rol kullanır. Yüksekten düşüğe: **SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER**. Her rol kendi seviyesinin altındaki tüm yetkileri otomatik olarak içerir. İzinler "deny by default" prensibiyle çalışır — bir rol açıkça yetkili olmadıkça eylem reddedilir.

**SUPER_ADMIN** sadece Neryth platform ekibi içindir, normal kullanıcılar bu rolü göremez. Sektör listesini, feature flag'leri, sistem ayarlarını yönetir.

**ADMIN** şirketinizin tam yetkili kullanıcısıdır. Tesis ekleyebilir, kullanıcı davet edebilir, faturalandırma ayarlarını değiştirebilir, manueller ve sertifikalar dahil her veriye erişir. Genellikle her şirkette 1-3 ADMIN bulunur (kurucu, operasyon direktörü, BT yöneticisi).

**MANAGER** bir veya birden fazla tesisin günlük operasyonunu yönetir. PM programı oluşturur, iş emri açar/atar/onaylar, bütçe görür, raporları çıkarır. Şirket genelinde ayar değiştiremez, başka tesisleri göremez.

**TECHNICIAN** kendisine atanan iş emirlerini görür, çalışır, fotoğraf yükler, çalışma saati girer, parça harcaması kaydeder. PM programını değiştiremez, başka teknisyenin işine müdahale edemez, maliyet bilgisi görmez.

**VIEWER** salt okunur erişim. Genellikle yöneticiler, denetçiler veya müşteri temsilcileri için. Hiçbir veri yazamaz/değiştiremez ama tüm raporlara, KPI'lara, iş emri detaylarına bakabilir.

**REQUESTER** en kısıtlı rol. Sadece arıza ihbarı (request) açabilir, kendi açtıklarını takip edebilir. Maliyet, teknisyen kim atandı, başka kullanıcıların verisi görünmez. Genellikle operatörler, üretim hattı çalışanları, müşteri portalına bağlanan dış kullanıcılar bu rolde olur.

## Bloklayan Kurallar (Sıkı Yetki Sınırları)

Bazı yetki ihlalleri sistemde sert bloklanır:

- **REQUESTER** maliyet bilgisini ve teknisyen atamasını göremez — UI'da bu alanlar tamamen gizlenir.
- **VIEWER** hiçbir yere yazamaz — tüm "Save", "Submit", "Delete" butonları render edilmez.
- **TECHNICIAN** PM schedule'ı değiştiremez veya iş emri onaylayamaz (sadece tamamlama bildirir, MANAGER kapatır).
- **MANAGER** şirket ayarlarını veya faturalandırmayı değiştiremez.
- **ADMIN** başka tenant'ı göremez veya sistem-seviye konfige erişemez.
- Sadece SUPER_ADMIN sektör listesi ve feature flag yönetir.
- Rol değişikliği sadece eşit veya üstü seviyenin yetkisindedir (MANAGER, ADMIN'i düşüremez).
- Self-elevation engellenir — kimse kendi rolünü yükseltemez.
- Non-admin kullanıcılar sadece atandığı tesisleri görür.
- Tesis oluşturma sadece ADMIN+ yetkisindedir.

## Tesis Bazında Rol Atama

V6 ile bir kullanıcının rolü her tesiste farklı olabilir. Örneğin: Ali, Tesis A'da MANAGER, Tesis B'de TECHNICIAN olarak atanabilir. Bu çoklu-rol modeli, çoklu tesisi olan büyük operatörler için kritiktir — bir kişinin tüm yetkilerini her tesise vermek yerine spesifik sorumluluk seviyeleri belirlenir.

Personnel → Kullanıcı detayı → "Tesis Atamaları" sekmesinden her tesiste hangi rolde olduğu görülür ve düzenlenir. Kullanıcı sisteme girdiğinde aktif tesis seçimine göre menüsü ve veri görünümü otomatik adapte olur.

## Rol Atama En İyi Uygulamaları

Yetki minimum prensibiyle dağıtılır — kişiye işini yapması için gereken minimum rolü verin. ADMIN yetkisi sadece şirket çapında ayar değiştirenlere; MANAGER yetkisi sadece bir tesisin operasyon kararını verenlere; TECHNICIAN yetkisi sahada çalışan herkese; REQUESTER yetkisi sadece arıza bildiren operatörlere/müşterilere verilir. Eski çalışanların rollerini hemen kaldırın — sistemden tamamen silmek yerine "deactivate" tercih edilirse, geçmiş kayıtların atıfı korunur ama hesap kullanılamaz.

---

```yaml
slug: facility-management
title: Tesis Yönetimi
part: SYSTEM
version: 4.0.0
```

# 04. Tesis (Facility) Yönetimi

## Çoklu Tesis Modeli

Neryth V6 ile her şirket istediği kadar tesis tanımlayabilir, her tesis kendi sektörüne sahiptir. Bir denizcilik şirketinin filosundaki her gemi ayrı bir tesistir; bir üretim grubunun her fabrikası ayrı tesistir; bir holding'in karma yapıdaki ofis, depo ve şantiyeleri her biri ayrı tesistir. Bu yaklaşım, tek bir hesap altında birbirinden farklı operasyonları yönetmenize ve uygun sektör özelliklerinden faydalanmanıza olanak verir.

Tesisler birbirinden tamamen izole çalışır: bir tesisteki iş emri başka tesise bağlı varlığa atanamaz, bir tesisin teknisyeni başka tesise atanan işi göremez. Bu izolasyon RBAC ile birleşince güçlü bir yetki ve veri sınırlaması oluşturur.

## Tesis Oluşturma

Sadece ADMIN rolü tesis oluşturabilir. **Tesisler → Yeni Tesis** ile sihirbaz açılır. Zorunlu alanlar: tesis adı, sektör (11 seçenek), zaman dilimi, para birimi. Opsiyonel alanlar: harita üzerinde fiziksel konum, açıklama, kapak görseli, ana iletişim kişisi.

Sektör seçimi tesisin kalan ayarlarını ve modül listesini belirler. Denizcilik seçilirse Sertifikalar, Klas Kuralları, Port-State modülleri otomatik açılır. Üretim seçilirse OEE, Hat ve Vardiya modülleri açılır. Sektör sonradan değiştirilebilir ama bazı modüller tetiklenemez ve mevcut veri kalır — temkinli olun.

## Tesis Hiyerarşisi (Site → Sub-Site → Asset)

Bir tesisin içinde Fleet/Sites menüsünden alt yapı oluşturulur. Üç seviyeli hiyerarşi standardı:

**Site** — fiziksel veya mantıksal birim. Bir gemi, bir bina, bir fabrika hattı, bir saha grubu olabilir.

**Sub-site** — site içinde alt birim. Geminin makine dairesi, binanın bir katı, fabrikanın bir bölümü.

**Asset** (varlık/ekipman) — gerçek ekipman. Pompa, jeneratör, klima, makine, vinç, vb. Asset'ler iş emirlerinin, PM programlarının, çalışma saati girişlerinin tutturulduğu nesnelerdir.

Hiyerarşi opsiyoneldir — tesis çok küçükse doğrudan tesise asset eklenebilir. Büyük operatörler genellikle 3 seviyeyi de kullanır.

## Tesis Bazında Özellik (Feature) Yönetimi

V6'nın temel kavramı facility-level feature gating'dir. Sektöre göre belirlenen feature preset her tesise otomatik uygulanır ama tesis ayarları menüsünden manuel ince ayar yapılabilir. Örnek: bir denizcilik tesisinde varsayılan olarak "Sertifika Modülü" açıktır, ihtiyacınız yoksa kapatabilirsiniz; ya da bir genel sektör tesisine "Çalışma Saati" modülünü açabilirsiniz.

Feature flag'leri tesis → Settings → Modules sekmesinden yönetilir. Bir feature kapatılırsa ilgili menü öğeleri ve sayfalar render edilmez ama altta kalan veri korunur — sonra tekrar açılırsa veri görünür hale gelir.

## Tesisler Arası Geçiş

Birden fazla tesise erişimi olan kullanıcılar header'daki tesis seçicisinden aktif tesisi değiştirir. Tesis değiştiğinde dashboard, listeler ve raporlar yeni tesisin verisine geçer. Aktif tesis seçimi tarayıcı oturumunda saklanır, yeni tarayıcıda son aktif tesis hatırlanır.

Yöneticiler "tüm tesisler" görünümüne geçebilir — bu görünümde dashboard, raporlar ve listeler tüm erişilebilir tesislerin birleşik verisini gösterir. Bu görünüm performans nedeniyle filtre desteğiyle sınırlandırılır (örneğin son 30 gün).

## Tesis Silme ve Arşivleme

Tesis silme tehlikelidir ve sadece ADMIN yetkisindedir — silmek yerine **arşivleme** önerilir. Arşivlenen tesis aktif listelerde görünmez, kullanıcılar erişemez ama tüm tarihsel veri korunur. Tesis sonradan tekrar aktive edilebilir.

Gerçek silme sadece test/yanlış oluşturulmuş tesisler için kullanılmalıdır. Silinen tesisin tüm iş emri, PM, parça hareketi, raporu kalıcı olarak yok olur. Silme için "tesis adını yazarak onaylayın" güvenlik adımı vardır.

---

```yaml
slug: team-personnel
title: Ekip ve Personel
part: SYSTEM
version: 4.0.0
```

# 05. Ekip ve Personel

## Personel Listesi

**Personnel** menüsü şirketinizin tüm kullanıcılarını listeler: aktif, davet bekleyenler, deaktif edilmiş hesaplar. Her satırda isim, e-posta, atanan tesisler, roller, son giriş zamanı ve durum görünür. Filtreler: rol, tesis, durum (aktif/davet/deaktif).

Bir personeli tıklayınca detay sayfası açılır: kişisel bilgiler (telefon, vardiya, rütbe, sertifikalar), tesis-rol atamaları, mesai/çalışma saatleri, atanan iş emirleri geçmişi, performans özeti (tamamlanan WO sayısı, ortalama tamamlama süresi, on-time rate).

## Davet Akışı

**Personnel → Davet Et** ile yeni kullanıcı eklenir. Akış:

1. E-posta adresi + tesis(ler) + rol(ler) belirlenir.
2. Davet e-postası gönderilir, kullanıcı 7 gün içinde kabul etmeli.
3. Kullanıcı şifre belirler ve giriş yapar.
4. İlk girişte "hoş geldin turu" gösterilir.

Davet süresi dolarsa MANAGER+ rolündeki kullanıcı yeni davet gönderebilir. Aynı e-posta zaten kullanılıyorsa hata döner — bir e-posta sadece bir Neryth hesabına bağlanabilir.

## Rütbe (Rank) Sistemi

Rütbeler, sektörlere özgü hiyerarşik unvanlardır. Denizcilikte: Kaptan, Çarkçıbaşı, İkinci Kaptan, Lostromo, Vardiyacı; havacılıkta: Başmühendis, Hat Mekaniği, Avionics Specialist; üretimde: Vardiya Amiri, Operatör, Kalite Kontrolör. Rütbeler, sektör preset'i ile birlikte gelir, ADMIN sektör Settings menüsünden özelleştirebilir.

Rütbe ataması rolden farklıdır: rol Neryth içindeki yetki seviyesi, rütbe kişinin organizasyondaki gerçek pozisyonudur. Aynı rolde (TECHNICIAN) farklı rütbede (Hat Mekaniği vs Avionics Specialist) iki kişi olabilir, raporlarda rütbeye göre filtrelenebilir.

## Mesai ve Çalışma Saatleri

Personel sayfasındaki "Mesai" sekmesinden çalışanın haftalık vardiya planı görülür. Bu bilgi planlama modülü tarafından kapasite hesabında kullanılır — bir teknisyene haftada 40 saat işiniz varsa 50 saatlik PM atamanız mümkün değildir. Vardiya planı serbest formda girilebilir veya Settings → Vardiya Şablonları üzerinden hazır şablon uygulanabilir (örneğin 5+2, 4+4, 6+1).

İzin günleri ve resmi tatiller takvime işlenir. PM programları otomatik olarak izinli teknisyene atanmaz, kapasite varsa diğer teknisyenlere kayar.

## Sertifika ve Eğitim Takibi

Her personelin sertifika listesi tutulur — STCW (denizcilik), Type Rating (havacılık), iş güvenliği eğitimi, ISO sertifikası, vb. Sertifika sona erme tarihi geldiğinde personel ve MANAGER otomatik bildirim alır (30/14/7/1 gün önce). Sona ermiş sertifika gerektiren işlerde sistem otomatik uyarı verir.

Eğitim kayıtları benzer şekilde tutulur. Yeni bir prosedür eklediyseniz veya cihaz değiştiyseniz "tüm teknisyenlerin X eğitimini alması gerekir" kuralı eklenebilir, dashboard'da takip edilir.

## Deaktivasyon

Çalışan ayrılırsa hesabı **silmeyin, deaktive edin**. Deaktif hesap giriş yapamaz ama geçmiş kayıtlardaki atıflar (örneğin 2 yıl önce o kişinin yaptığı bir bakım) korunur. Hesap geri açılırsa eski iş geçmişiyle birlikte gelir.

Silme sadece test hesapları veya GDPR / KVKK silme talepleri için kullanılmalıdır. Silinen hesabın yaptığı işler "Ayrılan Personel" placeholder'ına bağlanır.

---

```yaml
slug: fleet-sites
title: Filo, Sahalar ve Varlıklar
part: SYSTEM
version: 4.0.0
```

# 06. Filo, Sahalar ve Varlıklar

## Asset (Varlık) Kavramı

Asset, Neryth'te bakım yapılan herhangi bir fiziksel nesnedir. Bir gemi de asset, geminin makinesi de asset, makinenin yağ pompası da asset olabilir — sektörünüzün ihtiyaçlarına göre kapsam ayarlanır. Asset'ler iş emrinin, PM programının, çalışma saati girişinin tutturulduğu temel birimlerdir. Bir asset kaydında kod, ad, tip, üretici, model, seri numarası, alış tarihi, garanti durumu, üst-asset (parent), QR kod, fotoğraflar ve serbest meta-alanlar bulunur.

İyi yapılandırılmış asset hiyerarşisi raporlamada büyük fark yaratır. "Geminin makine dairesindeki tüm pompaların 12 aylık MTBF'i" sorusunu sormak için pompaların doğru ana-asset'e (makine dairesi) bağlı olması gerekir.

## Hiyerarşi Yönetimi

Fleet/Sites menüsü tesis içindeki asset hiyerarşisini ağaç görünümünde sunar. Yeni asset eklerken üst-asset seçilir, böylece otomatik konumlandırılır. Ağaç drag-and-drop ile yeniden düzenlenebilir — yanlış yere koyduğunuz bir cihazı doğru yere taşımak için tıklayıp sürükleyin.

Filo görünümü (Fleet) çoklu seyyar varlıklar (gemi, uçak, araç, traktör) için optimize edilmiştir — listeleme, durum göstergesi, harita üzerinde konum (varsa). Sites görünümü sabit kurulumlar (bina, fabrika, saha) için liste/tablo formatında çalışır.

## Kod ve QR Sistemi

Her asset benzersiz bir kod alır — Settings → Asset Kodlama Şablonu menüsünden formatı belirleyebilirsiniz (örneğin `{tesis-prefix}-{kategori}-{sıra}` → `IST-PMP-0042`). Kod hem Neryth içinde hem de fiziksel olarak ekipman üzerine yapıştırılan etikette kullanılır.

Her asset için otomatik QR kod üretilir. QR'i fiziksel olarak yapıştırın — teknisyen sahada telefonuyla okuduğunda doğrudan o asset'in detay sayfasına gider, hızlıca iş emri açar veya çalışma saati girer. QR boyutu ve etiket şablonu Settings → Etiket Şablonları menüsünden ayarlanır (Avery, Brother, Dymo şablonları desteklenir).

## Asset Detay Sayfası

Bir asset tıklandığında detay sayfası açılır. Sekmeler: **Genel Bilgi**, **PM Programları** (bu asset'e bağlı önleyici bakım), **İş Emirleri** (geçmiş ve aktif), **Çalışma Saati** (manuel girişler ve trend grafiği), **Parçalar** (BOM — Bill of Materials), **Sertifikalar** (eğer asset için sertifika takibi varsa), **Manueller** (ilgili dokümanlar), **Fotoğraflar**, **Etkinlik Geçmişi** (audit log).

Detay sayfası teknisyenin çoğu zaman ilk açtığı yerdir — sahada bir cihaza müdahale etmeden önce QR'i okur, geçmiş bakımları, manuel sayfasını, mevcut iş emrini görür.

## BOM ve Parça Bağlantısı

Her asset'in Bill of Materials (BOM) listesi tutulabilir — bu cihazın tipik olarak hangi parçalardan oluştuğu, her birinin Neryth stok kodu, kaç adet kullanıldığı. BOM, bir iş emri açıldığında otomatik öneri sunar: "Bu pompada genelde X yatak ve Y conta değişir, stoğunuzda Z adet var". Parça çıkışı (consumption) iş emrinden direkt yapılır.

BOM zorunlu değildir — küçük operatörler atlayabilir, büyük olanlar için stok planlama açısından kritiktir.

## Çoklu Tesis ve Mobil Asset'ler

Bir asset normalde tek tesise bağlıdır ama gemi/uçak/araç gibi mobil asset'ler tesis arasında transfer edilebilir (Fleet → Asset → Transfer). Transfer kayıtlanır, iş emri ve PM geçmişi tüm tesislerde takılı kalır.

---

```yaml
slug: work-order-lifecycle
title: İş Emri Yaşam Döngüsü
part: SYSTEM
version: 4.0.0
```

# 07. İş Emri (Work Order) Yaşam Döngüsü

## İş Emri Nedir

İş emri (WO — Work Order), Neryth'te yapılan herhangi bir bakım, onarım, kontrol veya operasyonel görevin kayıt birimidir. Plansız bir arıza müdahalesi de WO'dur, planlı önleyici bakım da WO'dur, sertifika yenileme süreci de WO olarak takip edilir. Her WO bir asset'e (veya tesise/sub-site'a) bağlıdır, bir teknisyene atanır, bir durumda bulunur ve yaşam döngüsü boyunca durumu değişir.

WO numarası benzersiz ve sırayla artan bir formatla atanır (örneğin `WO-1234`). Settings → WO Numaralandırma Şablonu menüsünden format ve prefix değiştirilebilir.

## WO Tipleri

Neryth dört temel WO tipi tanır:

**Önleyici Bakım (PM)** — bir PM programı tarafından otomatik üretilen WO. Tarih veya çalışma saati eşiği geldiğinde sistem otomatik açar.

**Düzeltici Bakım (Corrective)** — arıza sonrası açılan onarım WO'su. Genellikle plansızdır.

**Talep (Request)** — REQUESTER rolündeki kullanıcının açtığı arıza/talep ihbarı. Önce "Bekleyen Talepler" listesine düşer, MANAGER incelep onaylarsa Corrective WO'ya dönüşür.

**Genel Görev (General Task)** — bakım dışı operasyonel iş (sertifika yenileme, denetim hazırlığı, vb).

Tip sonradan değiştirilemez — yanlış tip seçildiyse WO iptal edilip yenisi açılır.

## WO Durumları

Standart durum akışı:

1. **Açık (Open)** — yeni oluşturulmuş, henüz başlanmamış.
2. **Atanmış (Assigned)** — bir teknisyene atanmış ama henüz başlanmamış.
3. **Devam Ediyor (In Progress)** — teknisyen "Başla" tuşuna bastı, çalışılıyor.
4. **Beklemede (On Hold)** — geçici olarak duraklatılmış (parça beklemesi, ekip beklemesi, tesis koşulları).
5. **Tamamlandı (Completed)** — teknisyen işi bitirdi, manager onayı bekliyor.
6. **Onaylandı / Kapatıldı (Closed)** — manager kontrol etti, WO finalize edildi, KPI'lara dahil oldu.
7. **İptal (Cancelled)** — iş yapılmayacak, sebep loglanır.

İş Reddi gibi alt-durumlar her geçişte loglanır. Audit log'da kim, ne zaman, hangi durumdan hangi duruma geçirdi görülür.

## WO Açma — Manuel Akış

**Bakım → İş Emirleri → Yeni** ile WO açılır. Zorunlu alanlar: başlık, tip, asset (veya tesis/sub-site), öncelik (Düşük/Orta/Yüksek/Acil), atanan teknisyen (opsiyonel, sonradan atanabilir). Opsiyonel: detaylı açıklama, beklenen tamamlanma tarihi, harcanacak parçalar, tahmini süre, fotoğraf/dosya ekleme.

Açıldığında WO "Açık" durumuna girer. Atama yapıldıysa "Atanmış" olur ve atanan teknisyene anlık bildirim gider.

## WO Üzerinde Çalışma — Teknisyen Akışı

Teknisyen mobilden veya web'den kendine atanan WO'yu açar, "Başla" tuşuna basar — durum "Devam Ediyor" olur ve geçen süre saymaya başlar. Teknisyen iş sırasında:

- Checklist varsa adımları sırayla işaretler.
- Fotoğraf yükler (önce/sonra fotoğrafları teşvik edilir).
- Harcanan parça(lar)ı stoktan düşer.
- Yorum/note ekler.
- Çalışma saati girişi yaparsa asset'in toplam saatine eklenir.

İş bitince "Tamamlandı" tuşuna basar — gerekli alanlar (checklist tamamlandı, fotoğraf eklendi, harcanan parça girildi) doldurulmuşsa durum geçer, doldurulmamışsa hata uyarısı çıkar.

## Kapama (Approval) Akışı

"Tamamlandı" durumdaki WO MANAGER+ rolünün onay listesinde görünür. Manager kontrol edip:

- **Onayla** — WO "Kapatıldı" olur, KPI'lara işler.
- **Geri Gönder** — bir sebep notuyla teknisyene geri döner, tekrar "Devam Ediyor" olur.
- **İptal Et** — iş yanlış yapıldıysa veya artık geçersizse.

Çoklu-aşamalı onay (örneğin teknisyen → vardiya amiri → manager) Settings → WO Onay Akışı menüsünden ayarlanabilir.

## SLA ve Eskalasyon

Her WO için SLA (Service Level Agreement) süresi tanımlanabilir — örneğin "Acil önceliklı WO 4 saat içinde tamamlanır". Süre dolmadan tamamlanmazsa otomatik eskalasyon devreye girer: önce atanan teknisyene uyarı, sonra MANAGER'a, en son ADMIN'e bildirim. SLA detaylı bölüm 10'da işlenir.

---

```yaml
slug: preventive-maintenance
title: Önleyici Bakım (PM)
part: SYSTEM
version: 4.0.0
```

# 08. Önleyici Bakım (PM)

## PM Programı Kavramı

Önleyici bakım programı (PM Schedule), bir asset'in belirli bir periyodda otomatik bakım WO'su oluşturmasını sağlayan kuraldır. Örneğin "Jeneratör G-001 her 250 çalışma saatinde yağ değişimi" veya "İlkyardım dolabı her ay kontrol edilir" gibi tekrarlayan görevler PM programı olarak modellenir. Sistem zamanı geldiğinde otomatik WO açar, atayacaksa atayıp bildirim gönderir.

İyi tasarlanmış PM programları, plansız arıza ihtiyacını %30-60 oranında azaltır. PM disiplini olmadan bakım reaktif kalır ve maliyet patlar.

## Tetikleme Kuralları (Trigger Rules)

PM programları üç tip tetikleyici destekler:

**Sabit zaman aralığı (Fixed interval)** — "Her 30 günde bir" veya "Her ayın 1'i" gibi takvim tabanlı. Çalışma saatinden bağımsız.

**Çalışma saati eşiği (Hours-based)** — "Her 250 saat çalışmadan sonra". Asset'e manuel girilen running hours okumalarına göre. Saat eşiği aşılınca tetiklenir.

**Karma (Combined)** — "Her 250 saat VEYA her 6 ay (hangisi önce gelirse)". En yaygın kullanım — bazı bakımlar zamanla bozulur (yağlama, conta), bazıları kullanımla (filtre, fren). Karma kural her iki riski de kapsar.

Ek tetikleyiciler: kilometre tabanlı (araçlar için), döngü sayısı tabanlı (vana, rölele için), basınç/sıcaklık eşiği (manuel ölçüm girişlerine göre).

## PM Oluşturma

**Bakım → PM Programları → Yeni** ile sihirbaz açılır. Zorunlu adımlar:

1. **Hedef asset(ler)** — tek asset veya filtre kriteri (örneğin "tesis A'daki tüm pompalar"). Filtre tabanlı seçim, yeni asset eklendiğinde PM otomatik kapsama dahil eder.
2. **İş tanımı (job plan)** — başlık, açıklama, beklenen süre, ihtiyaç duyulan teknisyen sayısı/yetkinliği.
3. **Tetik kuralı** — yukarıdaki üç tipten biri.
4. **Checklist** — yapılacak adımların listesi (Checklist Builder ile).
5. **Parça listesi** — bu PM'de tipik olarak harcanan parçalar (otomatik öneri için).
6. **Atama kuralı** — manuel mi (manager her seferinde atar) yoksa otomatik mi (belirli teknisyene veya rotasyona göre).
7. **Bildirim kuralı** — kaç gün önce hatırlatma mailı gitsin, atama anında SMS atılsın mı, vb.

PM kaydedildiğinde "aktif" durumda başlar, ilk WO bir sonraki tetik anında otomatik açılır.

## PM Takvimi

**Bakım → PM Takvimi** sayfası önümüzdeki dönemde tetiklenecek tüm PM'leri görsel takvimde sunar. Renk kodlaması: yeşil = uzakta, sarı = yakın (1 hafta içinde), kırmızı = bugün/geç. Liderler bu takvimle haftalık planlama yapar — kapasite hesabı ile PM yığılması engellenir, gerekirse PM'ler birkaç gün öne/arkaya kaydırılır.

Takvim sürükle-bırak destekler — bir PM'i farklı güne taşıyabilirsiniz, asset'in tetik kuralı korunur ama bu turdaki tetik tarihi override edilir.

## PM Performans Takibi

Her PM için "schedule compliance" metriği tutulur — programlanmış tetiklerin yüzde kaçı zamanında tamamlandı? Dünya standardı %90+ kabul edilir. Düşükse PM aralığı çok sıkı olabilir, kapasite yetersiz olabilir veya teknisyenlere düzgün atama yapılmıyor olabilir.

PM detay sayfasında geçmiş tetiklerin grafiği, ortalama tamamlama süresi, ortalama harcanan parça maliyeti, tamamlama oranı görünür. Düzenli aralıklarla PM optimizasyonu yapılır — bir PM hep "tamamen iyi durumda" çıkıyorsa aralık uzatılabilir, hep "kötü durum bulundu" çıkıyorsa aralık kısaltılabilir.

## PM İptali ve Pause

Bir asset hizmet dışına çıkarsa veya PM yanlış tasarlanmışsa PM "Pause" durumuna alınabilir — yeni WO üretmez ama silinmemiştir. Geri açılınca devam eder. Tamamen iptal etmek için "Arşivle" — kayıt korunur ama listelerde gizlenir.

## Sektörel PM Şablonları

Settings → PM Şablonları menüsünde sektöre özel hazır PM kütüphaneleri bulunur. Denizcilik için klas kuralları (DNV, ABS, Lloyd's) bazlı PM şablonları, havacılık için A/B/C/D check şablonları, üretim için TPM (Total Productive Maintenance) şablonları. Şablonu seçip asset'inize uyarlayarak hızlıca tam program kurabilirsiniz.

---

```yaml
slug: checklist-builder
title: Checklist Builder ve Dinamik Form
part: SYSTEM
version: 4.0.0
```

# 09. Checklist Builder

## Checklist Nedir

Checklist, bir iş emrinde sırayla tamamlanması gereken adımların listesidir. Basit "kontrol edildi/edilmedi" maddelerinden ölçüm girişlerine, fotoğraf zorunluluklarına, koşullu sorulara kadar zengin form öğeleri içerebilir. Her PM programının veya manuel WO tipinin standart checklist'i olabilir.

İyi tasarlanmış checklist üç fayda sağlar: işin atlamasız yapılmasını sağlar, ölçüm girişleriyle veri tabanı oluşturur (trend analizi), fotoğraflarla kanıt arşivler (audit ve sigorta için).

## Adım Tipleri

Checklist Builder şu adım tiplerini destekler:

**Onay kutusu (Checkbox)** — yapıldı/yapılmadı. En basit form.

**Çoktan seçmeli (Single choice)** — birkaç seçenek arasında biri (örneğin "İyi / Orta / Kötü").

**Çoklu seçim (Multi-select)** — birden fazla seçenek aynı anda işaretlenebilir.

**Sayısal ölçüm (Numeric input)** — ölçüm değeri girer (sıcaklık, basınç, voltaj). Min/max sınır tanımlanır, sınır dışı değer otomatik uyarı/eskalasyon tetikler.

**Metin (Text)** — serbest açıklama. Kısa veya uzun form.

**Fotoğraf (Photo)** — bir veya birden fazla fotoğraf zorunluluğu. Önce/sonra fotoğrafları için kullanışlı.

**İmza (Signature)** — teknisyen veya operatörün dokunmatik imzası. Düzenleyici denetim için kullanışlı.

**Koşullu adım (Conditional)** — önceki bir adımın cevabına göre görünür/gizlenir. Örneğin "Yağ seviyesi düşük" işaretlenirse "Hangi tür yağ eklendi" sorusu açılır.

## Şablon Yönetimi

Checklist'ler şablon olarak kaydedilir, birden fazla PM'de tekrar kullanılır. **Bakım → Checklist Şablonları** menüsünden tüm şablonlar listelenir. Yeni şablon oluştururken adımları sürükle-bırak ile sıralar, her adımın tipini ve detaylarını belirlersiniz.

Şablonlar versiyonlanır — bir şablonu güncellediğinizde mevcut çalışan WO'lar eski versiyonu kullanmaya devam eder, yeni WO'lar yeni versiyonu alır. Bu davranış denetim ve karşılaştırılabilirlik için önemlidir.

## Adım İşaretleme — Saha Akışı

Teknisyen WO'yu açtığında checklist sırayla görünür. Her adım sırayla tamamlanır — bazı şablonlar "sıralı zorunlu" (önceki tamamlanmadan sonraki açılmaz), bazıları "serbest sırayla" izin verir (örneğin pre-flight check her sırada yapılabilir). Mobil görünümde her adım büyük dokunmatik kontrollerle render edilir, eldivenli el için optimize edilmiştir.

Bir adım atlandığında veya başarısız olduğunda not zorunluluğu açılabilir — neden atlandığı/başarısız olduğu loglanır.

## Sınır Aşımı ve Otomatik Eylem

Sayısal ölçüm girişlerinde min/max sınır tanımlanırsa:

- Sınır içinde değer → adım yeşil onay.
- Sınır dışı değer → kırmızı uyarı + otomatik eylem seçenekleri.

Otomatik eylem örnekleri: Manager'a anlık bildirim, takip eden bir corrective WO açma, asset'i "dikkat" durumuna alma. Bu özellik özellikle kondisyon-tabanlı bakım için kritiktir — bir vibrasyon ölçümü eşiğin üstüne çıkarsa otomatik olarak detaylı analiz WO'su tetiklenir.

## Checklist Raporu

Tamamlanmış WO'ların checklist sonuçları toplu raporlarda görülebilir. "Son 90 gün içindeki tüm pompa PM'lerinde yatak vibrasyon ölçümleri" raporunu çıkarmak için Reports → Checklist Verileri → Filtre seçin. Trend grafiği otomatik üretilir, eşik aşımları işaretlenir.

---

```yaml
slug: sla-escalation
title: SLA ve Eskalasyon
part: SYSTEM
version: 4.0.0
```

# 10. SLA ve Eskalasyon

## SLA Kavramı

SLA (Service Level Agreement) iş emrinin maksimum tamamlanma süresinin taahhüdüdür. Acil bir arıza 4 saat, normal bir bakım 5 iş günü, planlı PM ise tetiklendiği günden itibaren 30 gün gibi farklı sürelerle modellenebilir. SLA, kuruluş içi disiplini sağlar (planlı süreler içinde işler bitirilir), müşteriye taahhüt edilen sürelerin takibi yapılır (özellikle MRO ve facility services iş modellerinde).

Neryth'te SLA, WO tipi ve önceliğe göre kural tabanlı tanımlanır.

## SLA Kuralı Oluşturma

**Settings → SLA Kuralları → Yeni** ile bir SLA kuralı eklenir. Tanımlamada:

- **Kapsam:** Hangi tesis(ler), hangi WO tipleri, hangi öncelik(ler).
- **Hedef süre:** Açılıştan itibaren X saat/gün.
- **İş günü mü, takvim günü mü:** İş günleri ile sayım, hafta sonu/tatil hesaba katılmaz; veya takvim günleri.
- **Hesaplama başlangıcı:** Açılış zamanı / atama zamanı / "Devam ediyor" durumuna geçiş zamanı.

Aynı WO'ya birden fazla kural denk gelirse Neryth en spesifik kuralı uygular (öncelik > tip > tesis > genel).

## Eskalasyon Akışı

SLA süresinin dolmasından önce belirli yüzdeliklerde uyarılar tetiklenir:

- **%50 eşiği:** Atanan teknisyene yumuşak uyarı.
- **%75 eşiği:** Teknisyen + ekip lideri uyarısı.
- **%90 eşiği:** MANAGER eskalasyonu.
- **%100 (geç):** ADMIN eskalasyonu, dashboard'da kırmızı işaret.

Yüzdelikler ve hedef alıcılar SLA kuralında ayarlanabilir. Eskalasyon e-posta + in-app bildirim olarak gider.

## Geç WO Yönetimi

Bir WO SLA'sını aştığında otomatik olarak "Geç (Overdue)" etiketi alır. Dashboard'da geç WO'lar prominent gösterilir — yöneticinin ilk gördüğü şey budur. Geç WO'nun nedeni "atanma gecikmesi", "parça yokluğu", "ekip kapasitesi", "müşteri erişim engeli" gibi standart kategorilere ayrılır, kapama sırasında zorunlu olarak seçilir.

Bu kategorizasyon analitiği güçlendirir — son çeyrekte geç WO'ların %60'ı parça yokluğundan kaynaklandıysa stok yönetimine yatırım yapma kararı verilir.

## SLA Performans Raporu

**Reports → SLA Performansı** sayfası SLA uyumluluğunu gösterir: tip, tesis, ekip, teknisyen bazında. Trend grafiği son 12 ayın SLA uyumunu izler. Hedef genelde %95+ olarak belirlenir, altında kalırsa kök neden analizi tetiklenir.

Bireysel teknisyenin SLA performansı performans değerlendirmelerinde kullanılır ama "ezici metrik" olarak değil — kapasite ve atama dengesi çok önemli, sadece teknisyen üzerinden değerlendirme adil olmaz.

## Customer-Facing SLA

REQUESTER kullanıcılarının açtığı talepler için "müşteri SLA" özelliği ayrı tanımlanabilir. Müşteri portalında "Talebiniz 4 saat içinde değerlendirilecektir" gibi taahhüt görünür, geç kalan talepler müşterinin görünür dashboard'unda işaretlenir. Bu özellik özellikle facility management ve MRO sektörlerinde kullanılır.

---

```yaml
slug: inventory-bom
title: Stok Yönetimi ve BOM
part: SYSTEM
version: 4.0.0
```

# 11. Stok ve BOM (Bill of Materials)

## Parça (Part) Kavramı

Parça, Neryth'te bakımda harcanabilen herhangi bir tüketim malzemesidir — yatak, conta, filtre, yağ, kemerli, vida, elektrik kondansatörü. Her parça için Neryth bir kayıt tutar: kod, ad, kategori, üretici, model, birim (adet/kg/litre), birim maliyet, mevcut stok, minimum stok, tedarikçi(ler), depo lokasyonu.

İyi yönetilen parça stoğu plansız arızada bekleme süresini sıfıra indirir — ihtiyaç duyduğunuz parça depoda hazır olur. Aşırı stok ise sermaye bağlar, raf ömrü kısa olan parçalar boşa gider. Optimum stok için minimum (re-order point) ve maximum seviyeleri parça başına tanımlanır.

## Stok Hareketleri

Beş tür hareket var:

**Giriş (Receipt)** — tedarikçiden gelen yeni parça stoğa eklenir. Fatura, irsaliye, satınalma siparişi (PO) bağlanabilir.

**Çıkış (Issue)** — bir WO için harcanan parça stoktan düşülür. Genellikle teknisyen WO içinden düşer, ayrıca depocu manuel düşüm yapabilir.

**Transfer** — bir depodan diğerine parça taşınması. Çoklu tesisli operatörler için yaygın.

**Sayım Düzeltmesi (Adjustment)** — fiziksel sayımda farklılık varsa düzeltme. Sebep zorunludur (zayi, hasar, yanlış sayım, vb).

**İade (Return)** — kullanılmayıp WO'dan iade edilen parça. Açılan ambalajdaysa "ikinci el stok" olarak ayrı tutulabilir.

Her hareket audit log'a düşer, kim ne zaman hangi sebeple yaptı görünür.

## Minimum Stok ve Otomatik Re-order

Her parça için minimum seviye tanımlandığında, stok bu seviyenin altına inerse Neryth otomatik uyarı yayınlar — Manager dashboard'unda "Stok Altında Parçalar" widget'ı, mailde günlük özet, in-app bildirim. Re-order miktarı (sipariş edilecek standart adet) tanımlandıysa otomatik PO taslağı üretilebilir, satın alma ekibi onaylayıp tedarikçiye gönderir.

## BOM (Bill of Materials)

BOM, bir asset'in (cihazın) tipik olarak hangi parçalardan oluştuğunu/tükettiğini listeleyen tabelodur. Asset detay sayfasındaki "Parçalar" sekmesinden tanımlanır. BOM'un üç temel faydası:

1. **Parça önerisi:** WO açıldığında bu asset için tipik parçalar otomatik öneriliyor — teknisyen tek tıkla harcamayı kaydediyor.
2. **Stok planlama:** "Bu asset için BOM'da 5 yatak var ve haftada 1 değişiyor; minimum stok 5 olmalı".
3. **Maliyet hesabı:** Bir asset'in toplam parça maliyeti BOM × kullanım sayısıyla hesaplanır.

BOM zorunlu değildir, küçük operatörler atlayabilir, büyük olanlar için disiplin kritiktir.

## Depo Yönetimi

Birden fazla deponuz varsa Settings → Depolar menüsünden tanımlarsınız. Her parça birden fazla depoda farklı stok bakiyelerine sahip olabilir. Çoklu-tesisli operatörlerde her tesisin kendi deposu olabilir, ana merkez deposu vardır.

Depo erişim yetkisi rol bazlı yönetilir — bir teknisyenin sadece kendi tesis deposundan parça çıkışı yapması sağlanır.

## Tedarikçi Yönetimi

Settings → Tedarikçiler menüsünden tedarikçi kayıtları tutulur. Her tedarikçi için iletişim, ödeme koşulları, geçmiş PO'lar, kalite skoru. Bir parçaya birden fazla tedarikçi bağlanabilir — biri "tercih edilen" diğerleri yedek.

PO oluşturulduğunda tedarikçiye otomatik e-posta gönderilebilir, alternatif olarak manuel paylaşım için PDF oluşturulur.

## Stok Sayım

Düzenli fiziksel sayım disiplini için **Inventory → Sayım** modülü mevcuttur. Bir sayım dönemi açılır, depocu(lar) parçaları sayar ve sisteme kaydeder. Fark tespit edilenler "düzeltme" olarak loglanır, sebebi belgelenir. Yıllık tam sayım + döngüsel sayım (cycle counting — her hafta belirli bir kategori) önerilir.

---

```yaml
slug: running-hours
title: Çalışma Saati ve Kilometre Takibi
part: SYSTEM
version: 4.0.0
```

# 12. Çalışma Saati (Running Hours) ve Kilometre

## Konsept

Bazı bakımlar çalışma saatine veya kilometreye göre tetiklenir — bir jeneratörün yağı 250 saat çalışmadan sonra değişir, bir araç filtresi 10000 km'de değişir, bir uçak motoru 1000 saatte revizyon görür. Bu metriklerin doğru takibi için Neryth manuel çalışma saati / kilometre giriş modülü sunar. Hatırlatma: Neryth donanım/sensör kullanmaz, tüm fiziksel okumalar saha personeli tarafından girilir.

Her asset için "saat takip ediliyor mu?" ayarı vardır — açıksa ilgili UI alanları görünür, kapalıysa sadece tarih bazlı bakım kullanılır.

## Manuel Giriş

Teknisyen veya operatör, asset'in detay sayfasından "Saat Girişi" butonuna basıp anlık okumayı girer. Tarih otomatik o anki zaman, manuel değiştirilebilir (geçmişte unutulan giriş için). Sistem önceki okumayla karşılaştırır:

- Okuma artmamışsa hata uyarısı (saat geri gidemez).
- Okuma çok yüksek artmışsa şüpheli işaretiyle uyarır (örnek: bir günde 100 saat artış normal değil — saat 24 saat var).

Şüpheli giriş kabul edilebilir ama "manuel onay" gerektirir — manager bakar, doğruysa onaylar.

## Mobil ve QR ile Hızlı Giriş

Saha ekibi telefonu ile asset üzerindeki QR'i okuyup hemen "Saat Girişi" yapabilir — 3 dokunmatla iş tamam. Bu akış, vardiya sonu rutini olarak benimsenirse veri kalitesi yüksek olur.

Toplu giriş için CSV import desteklenir — operatör Excel'de bir sütunda asset kodları, diğerinde okumalar listeler ve yükler. Eski sistemlerden migrasyon için kullanışlıdır.

## Eşik Tabanlı PM Tetiklenmesi

Bir PM programının tetik kuralı "Her 250 saatte bir" tipinde ise, Neryth her saat girişinden sonra bu eşiği kontrol eder:

- Eşik aşıldıysa otomatik PM WO'su açılır, atama kuralı çalışır, bildirim gider.
- Eşik aşılmadıysa "kaç saat kaldı" bilgisi dashboard'da gösterilir.

Bu otomatik kontrol, manuel PM takibinin hata payını ortadan kaldırır.

## Saat/KM Trend Analizi

Asset detay sayfasında "Saat/KM Trendi" grafiği çizilir — son 12 ayın okumaları. Trend kullanım yoğunluğunu gösterir, plansız duruşları (yatay çizgi dönemleri), aşırı kullanım atışlarını işaretler. Asset bazında ortalama günlük çalışma saati hesaplanır, sonraki PM tetik tarihinin tahmini takvim üzerinde gösterilir.

## Yedek (Standby) Asset Yönetimi

Bazı asset'ler nadiren çalışır (yedek jeneratör, yedek pompa). Bunlar için saatler yavaş ilerler ama düzenli "test çalıştırma" yapılır. Settings → Asset → Standby tip belirlendiyse, ek otomatik PM (örneğin "haftalık 15 dakika test") tetiklenir, böylece asset gerçekten çalışır durumda kaldığı doğrulanır.

## Sayaç Sıfırlama / Değiştirme

Bir asset'in saat sayacı arızalanıp değişirse, eski sayaç değeri kaydedilip yeni sayaç sıfırdan başlar. Bu durum manuel olarak işlenir — Asset → "Sayaç Değiştirme" akışı. PM kuralları otomatik olarak yeni sayaca göre adapte edilir, eski toplam çalışma saati ayrı bir alanda korunur.

---

```yaml
slug: certificates-surveys
title: Sertifika ve Survey Yönetimi
part: SYSTEM
version: 4.0.0
```

# 13. Sertifika ve Survey

## Sertifika Yönetimi (Modülü)

Sertifika modülü tesisin sektörüne göre otomatik açılır — denizcilik, havacılık, üretim (ISO 9001 vs), enerji (lisanslar), inşaat (yapı izinleri) gibi sektörlerde aktif gelir. Diğer tesislerde manuel açılabilir.

Sertifika kaydında: tip (örneğin "Class Survey", "STCW", "Type Rating"), düzenleyen kurum, sertifika numarası, başlangıç/bitiş tarihleri, kapsam (hangi asset/personel için), dosya (PDF/scan), yenileme şartları, maliyet, notlar.

## Yenileme Uyarı Sistemi

Her sertifikanın sona erme tarihinden 90/60/30/14/7/1 gün önce otomatik uyarı tetiklenir. İlk uyarılar yumuşak (e-posta), sonkilar agresif (SMS, dashboard kırmızı). Uyarı zinciri Settings → Bildirim Şablonları → Sertifika menüsünden özelleştirilebilir.

Uyarı geldiğinde, ADMIN/MANAGER yenileme sürecini WO olarak başlatabilir — "Sertifika Yenileme" tipindeki WO açılır, gereken adımlar (başvuru, denetim, ödeme, onay) checklist olarak tutulur.

## Survey (Denetim) Yönetimi

Survey, sertifikadan farklıdır — düzenleyici denetim/inceleme oturumudur. Denizcilikte annual/intermediate/special survey, havacılıkta heavy maintenance check, üretimde third-party audit gibi formlar.

Survey planlanırken: tarih, denetçi, kapsam, hazırlık checklist'i, beklenen WO'lar (denetim bulgu tipi). Denetimden sonra "bulgular" raporlanır, gerekenler corrective WO olarak açılır.

## Doküman Saklama

Sertifika ve survey ilgili dokümanlar (orijinal sertifika PDF'i, denetim raporu, fotoğraflar) sistem içinde saklanır. Dokümanlar tenant ve facility-scoped, audit trail ile korunur. KVKK/GDPR uyumlu silme ve saklama süre yönetimi Settings → Veri Politikası menüsünden ayarlanır.

## Sektörel Sertifika Şablonları

Sektör preset'leriyle birlikte tipik sertifika listeleri hazır gelir. Denizcilik için: SOLAS, MARPOL, ISM, ISPS, MLC, IOPP, ISSC, vb. Havacılık için: AOC, Type Rating, Medical, Recurrent Training. Şablonlar asset/personel atamasıyla otomatik takibe alınır.

## Audit Hazırlık

"Audit Pack" özelliği bir denetim öncesinde tüm gereken dokümanları, sertifikaları, son 12 ay WO geçmişini, PM uyumluluk raporunu, sertifika listesini tek bir paket halinde indirilebilir kılar. Reports → Audit Pack → Tarih aralığı + tesis seçin, ZIP olarak iner.

---

```yaml
slug: manuals-documents
title: Manueller ve Dokümanlar
part: SYSTEM
version: 4.0.0
```

# 14. Manueller ve Dokümanlar

## Manuel Modülü

Manuals menüsü teknik dokümanların merkezi arşividir — kullanıcı manuelleri, servis kitapları, parça katalogları, prosedür dokümanları, üretici talimatları. Yüklenen dokümanlar Neryth'in AI asistanları (özellikle Manual Chatbot) tarafından okunur ve sorularınızı yanıtlamada kullanılır.

Desteklenen formatlar: PDF, Word (.docx), Excel (.xlsx), düz metin (.txt), Markdown (.md). Görsel dokümanlar (resim taraması) için OCR pipeline da çalışır.

## Yükleme ve Etiketleme

**Manuals → Yeni** ile dosya seçilir, başlık ve etiketler atanır. Etiketler kritiktir:

- **Asset ilişkisi:** Bu manuel hangi asset(ler)e ait? Spesifik bir cihaz veya bir cihaz tipi (örneğin "tüm Caterpillar 3512 jeneratörler").
- **Sektör/kategori:** Bakım, operasyon, güvenlik, elektrik, hidrolik, yazılım gibi kategoriler.
- **Üretici/model:** Hangi marka/model için.
- **Dil:** Doküman hangi dilde yazılmış (orijinali). RAG pipeline çoklu dil destekler ama asistan kullanıcının dilinde cevap üretirken bu bilgiyi kullanır.

İyi etiketleme retrieval kalitesini doğrudan etkiler — etiketler filtreleme için chunk metadata'sına işlenir.

## Yükleme Sonrası Pipeline

Bir doküman yüklendiğinde arka planda şu adımlar otomatik çalışır:

1. **Metin çıkartma** — PDF'den metin, görsel sayfalardan OCR ile.
2. **Semantik chunking** — doküman 300-600 token'lık parçalara bölünür, başlık-paragraf bütünlüğü korunur.
3. **Embedding** — Qwen3-Embedding-8B modeli ile her chunk vektörlenir.
4. **Pgvector index** — embeddingler tenant+facility scoped olarak saklanır.

İşlem süresi büyük PDF'lerde birkaç dakika sürebilir. "İşleniyor" durumu Manuals listesinde görünür, tamamlandığında "Hazır" olur ve asistan sorularda kullanmaya başlar.

## Versiyon Yönetimi

Bir manuelin yeni versiyonu çıktığında "Yeni Versiyon Yükle" tuşuyla mevcut kayda eklenir, eski versiyon arşive geçer. Asistan varsayılan olarak güncel versiyonu kullanır ama eski versiyona referans gerekiyorsa filtre seçeneği vardır.

## Erişim Yetkisi

Manueller tenant içinde herkese görünür ama belirli rollere kısıtlanabilir — örneğin "yönetici el kitabı" sadece MANAGER+ rolünde okunabilir. Kısıtlama Manuel detay → Erişim ayarlarından yapılır.

REQUESTER rolü manuelleri göremez (genelde gizli teknik bilgi içerirler).

## Asistan Sorgu Akışı

Kullanıcı AI asistana bir soru sorduğunda:

1. Soru embedding'e dönüştürülür.
2. Pgvector'da kullanıcının erişimindeki manuallerden en yakın 5 chunk getirilir.
3. Eğer sonuç güçlüyse (cosine similarity > 0.72) → LLM bu chunk'lar üzerinden yanıt üretir, "Şirket manualinizden:" etiketi verir.
4. Sonuç zayıfsa → System Knowledge Base fallback'e düşer, "Neryth Kılavuzu'ndan:" etiketi verir.
5. İkisi de boşsa → "bilgi bulamadım" yanıtı.

Cevabın sonunda kaynak chunk'lar listelenir — kullanıcı tıklayınca dokümanın o sayfasına götürür.

## Doküman Silme ve KVKK

Bir manuel silinirse hem dosya hem chunks hem embedding'ler kalıcı olarak silinir, asistan o bilgiyi artık kullanamaz. Silme audit'lenir, geri alınamaz. Tedbirli silme önerilir — versiyonlama yerine silme tercih ettiyseniz nedenini açıklayan log notu zorunludur.

KVKK/GDPR kişisel veri içeren dokümanlar için Settings → Veri Politikası menüsünden saklama süresi tanımlanabilir, süre dolduğunda otomatik silinir.

---

```yaml
slug: ai-assistants
title: AI Asistanlar
part: SYSTEM
version: 4.0.0
```

# 15. AI Asistanlar

## Üç Asistan

Neryth üç farklı AI asistan sunar, hepsi aynı sohbet penceresinden erişilebilir ama farklı bilgi tabanları kullanır:

**Yardım Asistanı (Help Assistant)** — Neryth'in nasıl kullanılacağına dair sorulara yanıt verir. "Yeni bir tesis nasıl oluştururum?", "PM programını nasıl kurarım?", "Sertifika yenileme akışı nedir?" gibi. Bu asistanın ana bilgi kaynağı bu sistem kılavuzudur (system_kb).

**Manuel Asistanı (Manual Chatbot)** — kullanıcının yüklediği teknik dokümanlardan cevap üretir. "Bu jeneratörün yağ değişim aralığı nedir?", "Bu klimanın elektrik şeması hangi sayfada?", "X arıza kodu ne anlama gelir?" gibi spesifik sorular. RAG ile manuelleri retrieve eder.

**Bakım Asistanı (Maintenance Assistant)** — geçmiş iş emri verisine ve trendlere bakarak öngörü ve öneri sunar. "Pompa P-001 son 6 ayda kaç kere arızalandı?", "Hangi makinelerin arıza oranı artıyor?", "Önümüzdeki ay hangi PM'ler birikecek?" gibi analitik sorular.

Sohbet penceresinde asistan tipi otomatik tespit edilir — soru içeriğine göre uygun asistan devreye girer. Manuel olarak da seçebilirsiniz (sohbet üst kısmındaki tip seçici).

## Sohbet Açma

Sağ alt köşedeki yüzen sohbet ikonu her sayfada görünür. Tıklayınca sohbet paneli açılır. Sayfanız bir asset detayındaysa asistan o asset bağlamında çalışır — "bu cihazın..." sorularına direkt o cihazın geçmişiyle yanıt verir.

Sohbet geçmişi kullanıcının hesabında saklanır. Sol panelden eski sohbetlerinizi açabilir, devam edebilirsiniz.

## Etkili Soru Sorma İpuçları

İyi sonuç almak için:

- **Spesifik olun:** "Yağ değişimi" yerine "Caterpillar 3512 jeneratörün ana yağ değişim aralığı".
- **Bağlam verin:** Bir asset'le ilgiliyse asset kodunu yazın, ya da o asset sayfasındayken sohbet açın.
- **Doğal dilde sorun:** "SQL gibi" sorgu dili kullanmanız gerekmez, normal cümlelerle sorun.
- **Türkçe veya İngilizce:** Asistan 6 dilde çalışır (TR/EN/ES/ZH/DE/RU). Sorduğunuz dilde cevap alırsınız.

## Cevap Kaynağı ve Güven Skoru

Asistan her cevabın yanında kaynak etiketi gösterir:

- **Şirket Manualinden** (cyan rozet) — kullanıcının yüklediği dokümandan.
- **Neryth Kılavuzu'ndan** (gri rozet) — sistem bilgi tabanından.
- **Geçmiş İş Emri Verisinden** (mor rozet) — analitik sorgu sonucu.
- **Bilgi Bulunamadı** (turuncu rozet) — RAG ve KB'de cevap yok, asistan tahmin etmiyor.

Kaynak etiketine tıklarsanız hangi chunk/dosya/kayıttan geldiği detaylı görünür.

## Asistan Sınırlamaları

Asistan birkaç şeyi yapamaz:

- **Aksiyon almaz:** "WO oluştur" gibi imperatif komutlar şu an desteklenmez (gelecek versiyonda olacak). Asistan size adım adım yönlendirme yapar, siz UI'dan tıklarsınız.
- **Tahmin etmez:** Bilgisi olmadığı bir konuda "bilmiyorum" der, uydurmaz.
- **Multi-tenant izolasyonu kıramaz:** Sadece kendi şirketinizin verisine bakar, başka şirketlerin verisi yasaklı.
- **Maliyet bilgisi REQUESTER'a sızdırılmaz:** Rolünüze göre yanıt filtrelenir.

## Geri Bildirim

Her cevabın altında "👍 işime yaradı / 👎 yaramadı" butonları vardır. Tıklamanız asistanın iyileşmesinde kullanılır — geri bildirim verisi düzenli aralıklarla incelenir, sıkça başarısız sorgular için sistem kılavuzu güncellenir veya prompt iyileştirilir.

## Gizlilik

Sohbet içeriğiniz Neryth dışına çıkmaz — RAG ve LLM kendi sunucularınızda (veya Neryth'in özel bulutunda, plan tipinize göre) çalışır. OpenAI, Anthropic veya başka dış servise veri gitmez. Bu özellik düzenleyici denetim altındaki sektörler (denizcilik, savunma, sağlık) için kritiktir.

---

```yaml
slug: reports-analytics
title: Raporlar ve Analitik
part: SYSTEM
version: 4.0.0
```

# 16. Raporlar ve Analitik

## Standart Rapor Seti

Reports menüsü hazır raporlardan oluşur. En çok kullanılanlar:

- **WO Performansı:** Açılan, kapanan, geç, ortalama süre, SLA uyumu.
- **PM Schedule Compliance:** Tetiklenen, zamanında tamamlanan, geç tamamlanan PM oranı.
- **MTBF / MTTR:** Mean Time Between Failures, Mean Time To Repair — asset/asset tipi/tesis bazında.
- **Stok Hareketleri:** Giriş/çıkış/transfer/sayım, dönem ve depo bazında.
- **Maliyet Raporu:** WO başına maliyet, asset bazında toplam maliyet, parça vs işçilik dağılımı.
- **Teknisyen Performansı:** Tamamlanan WO, ortalama süre, on-time, müşteri puanı (varsa).
- **Sertifika Durumu:** Sona erecek/sona ermiş sertifikalar listesi.
- **Sektörel Raporlar:** Sektör preset'iyle birlikte gelir (örneğin denizcilikte "Class Survey Hazırlık").

Her rapor filtre desteği sağlar — tarih aralığı, tesis, ekip, asset tipi, vb.

## Tarih Aralıkları ve Karşılaştırma

Rapor üretirken tarih aralığı seçilir: bugün, dün, bu hafta, geçen hafta, bu ay, geçen ay, son 90 gün, özel aralık. Karşılaştırma seçeneği aktifse iki dönemi yan yana gösterir — örneğin "Bu ay vs Geçen ay MTBF değişimi".

Trend grafikleri varsayılan olarak son 12 ayı gösterir, 24/36 aya genişletilebilir.

## Pano Widget'ları (Custom Dashboards)

Standart raporların yanında kendi panonuzu kişiselleştirebilirsiniz. **Dashboard → Düzenle** moduna geçin, widget ekleyin/çıkarın/yeniden boyutlandırın. Mevcut widget tipleri:

- KPI kartı (tek metrik + trend ok'u)
- Çizgi grafik (zaman içinde metrik)
- Çubuk grafik (kategori karşılaştırması)
- Pasta grafik (oran)
- Liste (top 10 vs)
- Takvim (yaklaşan PM/sertifika)
- Harita (tesis/asset konumları)
- Tablo (filtrelenebilir veri)

Her widget'ın veri kaynağı seçilir, filtreleri ayarlanır. Pano kişisele kayıt edilir (sadece sizin görünür) veya tesis/şirket düzeyinde paylaşılabilir.

## Export

Tüm raporlar CSV, Excel ve PDF olarak indirilir. PDF özellikle yöneticiye sunum/audit için kullanılır — şirket logolu kapak sayfası, dönem bilgisi, üretim tarihi otomatik eklenir.

CSV/Excel export programatik kullanım için (Excel'de pivot, BI aracına yükleme). Büyük veri setleri için arka planda hazırlanır, indirilmeye hazırdığında bildirim gelir.

## Otomatik Rapor Yayını (Scheduled Reports)

Düzenli rapor ihtiyacınız için Settings → Otomatik Raporlar menüsünden program kurarsınız: rapor tipi, sıklık (haftalık/aylık), alıcı listesi, format. Sistem belirlenen zamanda raporu üretip e-postayla gönderir.

Örnek kullanım: "Her Pazartesi 08:00'de geçen haftanın WO Performans Raporu PDF olarak operasyon yöneticilerine gitsin".

## API Erişimi

Raporlar API üzerinden de çekilebilir — kendi BI aracınızla (Power BI, Tableau, Metabase) entegre edebilirsiniz. Settings → API → Anahtar Üret menüsünden API key alın, dokümantasyona göre endpoint çağırın. Tüm rapor verisi JSON olarak döner, tenant izolasyon ve rate limit korunur.

## Kullanım Verisi (Telemetry)

Raporların kullanım istatistikleri sistem tarafında tutulur — hangi raporlar en çok kullanılıyor, hangi widget'lar daha popüler. Bu veri ürün geliştirmede yol gösterir, kullanıcının kişisel verisi (hangi sorgu) işlenmez.

---

```yaml
slug: notifications
title: Bildirimler
part: SYSTEM
version: 4.0.0
```

# 17. Bildirim Sistemi

## Bildirim Kanalları

Neryth dört bildirim kanalı sunar:

- **In-app:** Header'daki çan ikonunda görünür, tıklayınca aksiyona götürür. Default açık.
- **E-posta:** Önemli olaylar için e-posta gönderir. Sıklık kişiselleştirilebilir.
- **SMS:** Acil durumlar için (eskalasyonların son aşaması, sertifika geçer kalan süre, vs). Plan tipine göre bedava ya da kullanım bazlı ücretli.
- **Push (Mobil):** Mobil uygulama yüklü ve oturum açıksa anlık.

Her kullanıcı kendi tercih kombinasyonunu Settings → Bildirim Tercihleri menüsünden ayarlar.

## Bildirim Tipleri

Sık kullanılan tipler:

- **WO atandı / değiştirildi:** Atanan teknisyene anlık.
- **WO geç (overdue):** Teknisyen + manager.
- **PM tetiklendi:** Atanan ekip + manager.
- **Sertifika yaklaşıyor / sona erdi:** Sahibi + manager.
- **Stok altı:** Manager + satınalma sorumlusu.
- **Onay bekliyor:** Manager (kapama sırası).
- **Yeni REQUESTER talebi:** Manager.
- **Sistem uyarıları:** Backup hatası, lisans yenileme, vs (ADMIN'e).

## Akıllı Bildirim (Smart Throttling)

Eskı sistemlerin sık şikayeti "spam bildirim". Neryth akıllı throttling kullanır:

- Aynı kullanıcıya aynı tip 5 dakika içinde 3'ten fazla aynı içerikli bildirim çıkmaz, özetlenir.
- Vardiya dışı saatlerde (gece 22:00 - sabah 07:00) sadece "kritik" işaretli bildirimler push'lar; diğerleri sabah birikimli özet olarak gider.
- Tatil ve izin günleri kontrol edilir — izinli teknisyene bildirim çıkmaz, alternative atanır.

Bu kuralların eşikleri Settings → Bildirim Politikası menüsünden ayarlanabilir.

## Toplu Bildirim (Broadcast)

Yöneticiler tüm ekibe veya bir gruba toplu duyuru gönderebilir — Settings → Duyurular menüsü. Örnek: "Yarın bakım gerçekleşecek, X aralarda erişim olmayacak". Duyurular in-app + e-posta olarak çıkar.

## Şablonlar

Bildirim metinleri şablon olarak yönetilir, çok dilli — kullanıcının diline göre uygun şablon kullanılır. Settings → Bildirim Şablonları menüsünden özelleştirilebilir, marka tonu eklenir, ek değişkenler ($facility_name, $wo_number, $assignee) kullanılabilir.

## Test ve Doğrulama

Yeni bir bildirim kuralı eklediğinizde Settings → Bildirim Test menüsünden test gönderebilirsiniz. Test bildirimleri "[TEST]" prefix'i ile gelir, gerçek mesajlar gibi davranır ama log'a "test" olarak işaretlenir.

## Bildirim Geçmişi

Her kullanıcı kendi bildirim geçmişine erişir — son 90 gün boyunca aldığı tüm bildirimleri arar/filtreler. Bir bildirimi kaçırmışsa veya tekrar görmek istiyorsa kullanışlıdır.

---

```yaml
slug: mobile-usage
title: Mobil Kullanım
part: SYSTEM
version: 4.0.0
```

# 18. Mobil Kullanım

## Mobil Uygulama vs Mobil Web

Neryth iki mobil deneyim sunar:

**Mobil Uygulama** (iOS / Android — App Store / Play Store) — push bildirim, offline çalışma desteği, kamera/QR optimizasyonu, biyometrik giriş (Face ID / parmak izi). Saha ekibi için önerilen.

**Mobil Web** — herhangi bir tarayıcıdan tam responsive arayüz. Kurulum gerekmez ama push yok, offline destek sınırlı.

Aynı işin %95'i iki kanaldan da yapılabilir. Saha ekipleri (denizcilik, inşaat, telekom kule) için yerel uygulama deneyimi belirgin daha iyidir.

## Saha Akışı: QR + WO

Tipik saha senaryosu:

1. Teknisyen ekipmana yaklaşır, ekipman üzerindeki QR'i telefonuyla okur.
2. Doğrudan asset detay sayfası açılır.
3. "Yeni WO Aç" tuşuna basar, sorunun fotoğrafını çeker, kısa açıklama yazar.
4. Manager'a otomatik bildirim gider, WO sıraya girer.

Toplam süre: 30 saniye. Eski usülde "ofise dön → bilgisayar aç → asset bul → WO oluştur" akışı 5-10 dakika sürer.

## Mobil Checklist Doldurma

Atanmış WO'da mobil checklist tek-elle çalışacak şekilde optimize edilmiştir — büyük dokunmatik alanlar, eldiven uyumlu, parlak güneşte okunabilen kontrast. Fotoğraf çekilen adımlarda kamera açılır, geometrik düzeltme ve sıkıştırma otomatik. Voice-to-text desteği ile not girilebilir (gürültülü ortamlarda dikkat).

## Offline Çalışma

İnternet bağlantısı yok veya zayıf yerlerde (gemi makine dairesi, fabrika kazan dairesi, yerel kapsama dışı saha) Neryth uygulaması son 7 günün veri özeti ile offline çalışır. Açabilir, checklist doldurabilir, fotoğraf çekebilir. Bağlantı geri geldiğinde otomatik senkronize olur.

Çakışma yönetimi: aynı WO'da iki kişi farklı offline değişiklik yaptıysa son senkronizasyona kadar yapılan değişiklikler manuel "merge" akışı sunar.

## Konum (GPS)

Asset konumları tanımlıysa "Beni En Yakın Asset'e Götür" özelliği saha ekibine harita üzerinde rota gösterir. Büyük tesisler ve filo operasyonları için kullanışlı.

WO açıldığında otomatik GPS koordinatı kaydedilir (kullanıcı izin verirse) — sahada gerçekten orada olduğu kanıtı, daha sonra denetim için.

## Pil ve Veri Tasarrufu

Mobil uygulama düşük veri kullanımına optimize edilmiştir — fotoğraflar varsayılan olarak 1024px sıkıştırılır, gerekirse "yüksek kalite" seçilir. Sürekli polling yerine push tabanlı senkronizasyon. Tipik teknisyen günlük kullanımı 50 MB altındadır.

---

```yaml
slug: settings-preferences
title: Ayarlar ve Tercihler
part: SYSTEM
version: 4.0.0
```

# 19. Ayarlar ve Tercihler

## Genel Yerleşim

Settings menüsü iki seviyede çalışır:

**Şirket ayarları** (ADMIN+ erişimi) — şirket adı, logo, varsayılan dil, faturalandırma, kullanıcı politikaları, sektör listesi (SUPER_ADMIN), API anahtarları, modül flagleri.

**Kullanıcı tercihleri** (her kullanıcı kendi) — dil, tema, bildirim tercihleri, klavye kısayolları, varsayılan görünüm seçenekleri.

Ayarlar tab'lara ayrılmıştır: Genel, Görünüm, Bildirimler, Güvenlik, Entegrasyonlar.

## Görünüm

**Tema:** Açık / Koyu / Sistemi Takip. Açık varsayılan, koyu tema uzun çalışmalarda göz yorgunluğu azaltır.

**Yoğunluk:** Standart / Kompakt — kompakt görünüm satır yüksekliklerini düşürür, ekrana daha çok kayıt sığar (yöneticiler için).

**Renk vurgusu:** Cyan (varsayılan) / Mavi / Yeşil / Mor — marka renk paletinizden veya kişisel tercihinizle.

## Dil ve Yerelleştirme

Şu an aktif diller: Türkçe, İngilizce, İspanyolca, Çince, Almanca, Rusça. Sistem tarayıcı dilini otomatik tespit eder, manual override edilebilir. Tarih biçimi (DD/MM/YYYY vs MM/DD/YYYY) ve sayı biçimi (1,234.56 vs 1.234,56) bölgesel ayarla otomatik gelir.

Dil değişikliği anlık uygulanır — sayfa yenilemeye gerek yok. Sertifika ve manuel dosyaları kendi orijinal dillerinde kalır, asistan kullanıcının diline çevirir veya orijinalinde sunar (kullanıcı tercih eder).

## Güvenlik

**Şifre politikası:** Minimum uzunluk, karmaşıklık, geçerlilik süresi.

**İki faktörlü kimlik doğrulama (2FA):** TOTP uygulaması (Google Authenticator, Authy, 1Password). Şirket politikasına göre zorunlu kılınabilir.

**SSO (Single Sign-On):** Enterprise plan tipinde Azure AD, Google Workspace, Okta entegrasyonu. Kullanıcı şifreleri kendi IdP'sinde tutulur.

**Oturum süresi:** Aktif olmayan oturumun ne kadar sonra kapanacağı. Default 8 saat, hassas iş için 1 saat önerilir.

**API Key yönetimi:** Anahtar üret/iptal et, hangi kullanıcı için, hangi rol kapsamında.

**Audit Log:** Sistem üzerindeki tüm önemli aksiyonların kaydı. Reports → Audit Log menüsünden filtrelenip export edilebilir.

## Entegrasyonlar

Çıktı/girdi entegrasyon noktaları:

- **E-posta:** SMTP ayarları (kendi mail sunucunuzu kullanmak isterseniz).
- **Webhook:** Belirli olaylarda (WO açıldı/kapandı, PM tetiklendi) dış sisteme HTTP POST.
- **API:** REST API anahtarı, dokümantasyon linki.
- **CSV Import/Export:** Toplu veri taşıma.
- **Excel Export Şablonları:** Kendi rapor formatınızı tanımlayın.
- **ERP/Muhasebe:** Standart konektörler (NetSuite, SAP, QuickBooks) — plan tipine göre.

## Yedekleme ve Veri Politikası

Neryth günlük tam yedek alır, 30 gün retention süresi. Felaket kurtarma RPO < 1 saat, RTO < 4 saat.

Veri saklama süreleri sektörel düzenleyici gereksinimlere göre ayarlanabilir — örneğin denizcilikte 5 yıl, sağlıkta 10 yıl. Süre dolan kayıtlar otomatik silinir veya arşivlenir, politika kuralınıza göre.

GDPR/KVKK Madde 17 (silme hakkı) destekli — bir kullanıcı silme isteğinde bulunursa süreç başlatılır, denetimden sonra kişisel veri tamamen silinir, anonim atıflar (kayıt sahibi değişmiş) kalır.

## Faturalandırma

ADMIN rolü Settings → Faturalandırma sekmesinden plan tipini, kullanıcı sayısını, fatura geçmişini görür. Plan değişiklikleri (yükseltme/düşürme) anında etkilidir, faturalandırma orantılı pro-rated yapılır.

Ödeme yöntemi (kredi kartı, banka havalesi, kurumsal fatura) ve fatura adresi yine aynı menüden yönetilir.

---

# Part 2 — Sektör Rehberi

---

```yaml
slug: sector-default
title: Genel Sektör (DEFAULT)
part: SECTOR
sectorTag: DEFAULT
version: 4.0.0
```

# 20. Genel Sektör (DEFAULT)

## Kapsam

DEFAULT sektörü, özelleşmiş bir sektör preset'ine ihtiyaç duymayan veya çoklu sektör çalışan tesisler için temel pakettir. Bir ofis kompleksi, küçük bir atölye, jenerik bir depo veya çok-amaçlı bir bina için uygun olabilir.

Modül seti: Asset Yönetimi, İş Emri, PM, Checklist, SLA, Stok/BOM, Çalışma Saati, Personel, Manueller, AI Asistanlar, Raporlar. Sektör-spesifik modüller (Sertifika ön-tanım, Klas/Survey, OEE, vs) varsayılan olarak kapalıdır, ihtiyaç oldukça açılır.

## Tipik Asset Hiyerarşisi

Genel sektörde tipik 2-3 seviyeli hiyerarşi: tesis → bina/bölge → ekipman. Daha karmaşıksa standart Site → Sub-site → Asset modeli kullanılır.

## Önerilen PM Stratejisi

Genel sektör için iyi başlangıç: kritiklik analizi yapılmış asset'ler için 12 aylık PM, daha sonra deneyime göre aralık optimize edilir. Çalışma saati takibi yoksa sadece takvim tabanlı PM yeterli.

## Yaygın Kullanım Senaryosu

Küçük-orta ölçekli işletmeler — restoran zinciri (her şube bir tesis), perakende mağazalar, ofis kompleksi yöneticileri (HVAC, asansör, jeneratör), küçük üretim atölyeleri. Neryth'i ilk adım olarak kuruyorlarsa DEFAULT'tan başlayıp ihtiyaca göre özelleşmiş sektöre geçebilirler.

---

```yaml
slug: sector-maritime
title: Denizcilik Sektörü
part: SECTOR
sectorTag: MARITIME
version: 4.0.0
```

# 21. Denizcilik (Maritime)

## Kapsam

Maritime sektörü, gemi (kargo, tanker, yolcu, balıkçı, römorkör, yat) operatörleri için özelleşmiştir. Her gemi tipik olarak ayrı bir tesis (facility) olarak yapılandırılır. Bir filonun farklı gemi sınıflarından oluşması durumunda her gemiye uygun preset uygulanır.

## Asset Hiyerarşisi

Standart denizcilik hiyerarşisi: Gemi → Bölgeler (Makine Dairesi, Köprü Üstü, Güverte, Depolar) → Sistem (Ana Makine, Yardımcı Makine, Ballast, Bilge, Yangın, Soğutma) → Ekipman (pompa, kompresör, jeneratör, motor, kazan).

Klas kuralları (DNV, ABS, Lloyd's, BV, RINA, NK) ile uyumlu hiyerarşi şablonları sektör preset'iyle hazır gelir.

## Sertifika Yönetimi

Denizcilik için kritik sertifikalar takip edilir:

- **SOLAS** (Safety of Life at Sea) sertifikaları
- **MARPOL** (Marine Pollution) sertifikaları — IOPP, IAPP, ISPP, ISGGAS
- **ISM** (International Safety Management Code) — DOC, SMC
- **ISPS** (International Ship and Port Facility Security) — ISSC
- **MLC** (Maritime Labour Convention) — DMLC
- **Klas Sertifikaları** — annual / intermediate / special survey
- **Tonnage Certificate, Load Line, Minimum Manning**

Her sertifika için yenileme süreci PM olarak modellenebilir, gerekli denetim hazırlığı checklist'lerle desteklenir.

## Survey Yönetimi

Klas survey'leri (annual/intermediate/special) takvimde merkezdedir. 5 yıllık survey döngüsü standart, intermediate 2.5 yılda bir. Survey öncesi hazırlık checklist'i klas kurumunun gerekliliklerine göre özelleştirilir. Survey sonucu "açık öneriler" (recommendation) ve "şartlar" (condition of class) WO olarak otomatik açılır, takip edilir.

## Çalışma Saati Takibi

Ana makine, yardımcı makinalar, jeneratörler için running hours kritiktir. Engine room logbook'tan günlük okumalar Neryth'e girilir (manuel veya CSV import). PM tetikleri çalışma saati eşiğine bağlıdır — örneğin "Ana makine yağ değişimi her 500 saatte".

## Stok Yönetimi (Spare Parts)

Gemilerde sınırlı kapasitede çok çeşitli yedek parça bulunur. Critical spare list (CSL) klas zorunluluğudur, sertifikalı yedeklerin minimum stoğu garantilenmelidir. Neryth'te critical spare etiketi ile bu parçalar ayrı raporlanır, eksik/yetersiz olunca ADMIN bildirim alır.

## Liman ve Port-State Kontrolleri

Liman ziyareti bir "event" olarak takip edilir. Port-state inspection (PSC) hazırlık checklist'i varsa düzenleyici uyumluluk kanıt dosyaları organize edilir. Önceki PSC bulguları kayıt altında, tekrarlamamak için.

## DOC ve SMC Süreçleri

Şirketin (DOC) ve geminin (SMC) yönetim sistemi sertifikaları için iç ve dış denetim takvimi tutulur. Yıllık iç denetim, beş yıllık external audit hazırlığı. Denetim bulguları (NC — non-conformity) WO olarak açılır, kapama kanıtı dosyalanır.

## Raporlar

Maritime tesislerde özel raporlar: Engine Performance Trend (saatte yakıt, sıcaklık, basınç değerleri), Class Recommendation Status, Defect List (open/closed), MLC Hours of Rest compliance, Garbage and Sewage discharge log.

---

```yaml
slug: sector-aviation
title: Havacılık Sektörü
part: SECTOR
sectorTag: AVIATION
version: 4.0.0
```

# 22. Havacılık (Aviation)

## Kapsam

Aviation sektörü, hava aracı operatörleri ve MRO (Maintenance, Repair, Overhaul) tesisleri için özelleşmiştir. Her hava aracı bir tesis olarak yapılandırılabilir; MRO tesisleri ise kendileri tek tesis, üzerinde çalıştıkları hava araçları sub-site/asset olarak modellenir.

## Hiyerarşi

Tipik hava aracı hiyerarşisi: Aircraft → ATA Chapter (21 Air Conditioning, 27 Flight Controls, 32 Landing Gear, 73 Engine Fuel, vb) → Component → Part. ATA standardına uyumlu kategorizasyon raporlamada düzen sağlar.

## A / B / C / D Check Programları

Havacılık bakım hiyerarşisi standartlaşmıştır:

- **A Check** — yaklaşık 500 uçuş saatinde, 8-10 saat süren rutin kontrol.
- **B Check** — yaklaşık 6 ayda bir (büyük üreticiler artık A'ya birleştirir).
- **C Check** — yaklaşık 18-24 ayda bir, 1-2 hafta süren kapsamlı bakım.
- **D Check (Heavy Maintenance)** — yaklaşık 6-10 yılda bir, 1-2 ay süren tam revizyon.

Her check'in kendi PM şablonu hazır gelir, uçak tipi ve operatör programına göre uyarlanır.

## MEL ve CDL

MEL (Minimum Equipment List) ve CDL (Configuration Deviation List) takibi modüldedir. Bir MEL item açık olduğunda WO statüsü ve kalan sürede uçma izni etkilenir, dispatcher dashboard'da görünür.

## Component Tracking

Her uçak bileşeninin (engine, APU, landing gear, vb) kendi takvim hayatı (calendar life), uçuş saati hayatı (flight hours), uçuş döngüsü hayatı (flight cycles) takip edilir. Bileşen değişiminde "off-aircraft" zamanı ve serisi loglanır, daha sonra başka bir uçağa monte edilebilir, geçmişi taşınır.

## Sertifika ve Lisans

- AOC (Air Operator Certificate)
- Type Certificate, STC (Supplemental Type Certificate)
- Personnel: Type Rating, Recurrent Training, Medical Certificate, Aviation English
- Audit: Quality Audit, Safety Audit, Civil Aviation Authority

## Reliability Programı

Filo bazında aerodynamik trend analizi: warranty kararları, IFE (In-Flight Entertainment) komponenet ömrü, motor kondisyon raporu (ECM). Bu trendler aylık reliability raporu olarak çıkar, gereksiz veya yetersiz bakım tespit edilirse PM aralıkları ayarlanır.

## Defect Tracking ve PIREP

PIREP (Pilot Report) ve Cabin Crew Report'lar uçuş sonrası kayıt edilir, önemine göre triaj olur (no-defer, transit, deferred). Tekrarlayan PIREP'ler "trend defect" olarak işaretlenip kök neden analizi tetiklenir.

## Compliance ve Düzenleyici Uyum

EASA, FAA, ICAO regulasyonlarına uyumlu rapor template'leri. Audit hazırlığı için "compliance pack" özel raporu — son 12 ay tüm WO, MEL, training kayıtları zip olarak indirilir.

---

```yaml
slug: sector-manufacturing
title: Üretim Sektörü
part: SECTOR
sectorTag: MANUFACTURING
version: 4.0.0
```

# 23. Üretim (Manufacturing)

## Kapsam

Manufacturing sektörü, fabrikalar, üretim hatları, atölyeler için özelleşmiş. Her fabrika genellikle bir tesis, hatlar sub-site, makineler asset.

## Asset Hiyerarşisi

Fabrika → Üretim Hattı → Bölge (montaj, kontrol, paketleme) → Makine → Komponent. Üretim hattı bütününde "OEE" hesaplanırken hat içindeki her makinenin kendi MTBF/MTTR'ı tutulur.

## OEE (Overall Equipment Effectiveness)

OEE = Availability × Performance × Quality. Üretim sektörünün en kritik metriği. Neryth'te şu girdiler tutulur:

- **Availability:** planlanan üretim süresinden duruşları çıkar.
- **Performance:** ideal cycle time / gerçek cycle time.
- **Quality:** kabul edilen ürün / toplam ürün.

OEE %85+ "world-class", %60-80 normal, %60 altı iyileştirme gerekli. Trend grafiği vardiya, hat, makine bazında çıkar.

## Vardiya Yönetimi

Üretim 7/24 çalışıyorsa 3-vardiya / 4-vardiya / pattern yönetimi gerekir. Her vardiya için ayrı kapasite planlaması, PM atamaları ve KPI'lar tutulur. Vardiya değişiminde "shift handover" notu girilir.

## Downtime Kategorizasyonu

Her duruş bir kategoriye ayrılır:

- **Planlı:** PM, setup/changeover, mola.
- **Plansız Mekanik:** mekanik arıza, makine duruşu.
- **Plansız Elektriksel:** elektrik kesintisi, kontrol panosu arızası.
- **Operasyonel:** malzeme bekleme, operatör eksikliği, kalite sorunu.
- **Dış:** elektrik şebekesi, doğal afet.

Kategorize duruşlar Pareto analizi ile en sık nedenler tespit edilir, öncelikli iyileştirme alanları belirlenir.

## TPM (Total Productive Maintenance)

TPM disiplini için autonomous maintenance (operatör tarafından yapılan günlük temizlik/yağlama/kontrol) checklist'leri, planlı bakımın yanında merkezi tutulur. 5S programı (Sort, Set in order, Shine, Standardize, Sustain) checklist desteği vardır.

## Kalite Bağlantısı

Kalite kontrolde tespit edilen ürün kusurları üreten makineye bağlanır — "bu hat son hafta %5 fire verdi, hangi makinede sorun var?". MES/SCADA sistemi entegrasyonu varsa otomatik veri akışı, yoksa manuel girilebilir.

## Spare Parts Strategy

Üretim hatlarında "ROP" (Re-order Point) ve "ROQ" (Re-order Quantity) sıkı yönetilir. Critical spare list — bir saat duruş binlerce dolar maliyet anlamına geldiği için hazır olunmalı. Stok/maliyet trade-off'u finans tarafıyla birlikte yönetilir.

## Compliance — ISO 9001, IATF 16949

Üretim sektörünün düzenleyici çerçevesi: ISO 9001 (Quality Management), IATF 16949 (Automotive), ISO 14001 (Environmental), ISO 45001 (Health and Safety). Audit hazırlığı için doküman versiyonlama, training kayıtları, eylem planı takibi gereklidir.

---

```yaml
slug: sector-facility-management
title: Tesis Yönetimi Sektörü
part: SECTOR
sectorTag: FACILITY_MANAGEMENT
version: 4.0.0
```

# 24. Tesis Yönetimi (Facility Management)

## Kapsam

Bina/kompleks/AVM operatörleri ve hard FM hizmet sağlayıcılar için. Her bina/kompleks bir tesis. Çok-binalı portfolyo (örneğin 50 mağazalı zincir) her bina ayrı tesis olur.

## Asset Hiyerarşisi

Bina → Kat → Bölge (lobby, ofis alanı, mutfak) → Sistem (HVAC, elektrik, hidrolik, BMS) → Ekipman.

## HVAC (Heating, Ventilation, Air Conditioning)

FM'in en kritik sistemi. Filtre değişim takvimleri, soğutma kulesi temizlikleri, fan motor PM'leri, refrigerant kaçak kontrolleri. EPA / ASHRAE / yerel düzenlemelere uyum sertifikaları takip edilir.

## Asansör ve Yürüyen Merdiven

Aylık güvenlik kontrolleri, yıllık tam test, düzenleyici sertifika yenileme (TÜV, A.S.M.E veya yerel makul güvenlik kuruluşu). Asansör arızası kullanıcı dostu olmadığı için hızlı SLA önemlidir — genelde 4 saat içinde teknisyen, 24 saat içinde tamir.

## Elektrik ve UPS

Trafo, ana pano, UPS, jeneratör. UPS aküler 4-5 yıllık ömüründe kapasite testi gereklidir. Jeneratör haftalık no-load test, aylık load-bank test rutin.

## Yangın Sistemi

Sprinkler, alarm, söndürücü kontrolleri. Yıllık periyodik tam test (NFPA standardı), her aylık kısmi kontrol. Yangın departmanına yönelik denetim hazırlığı.

## BMS / SCADA Entegrasyonu

Building Management System veri akışı varsa Neryth'le entegre edilebilir — alarm geldiğinde otomatik WO açılır, sıcaklık eşik aşımları log'lanır. Manuel entegrasyon olmadığı durumda günlük raporu CSV olarak yüklenebilir.

## Tenant Service Requests

Kiracı/kullanıcı portalı: bina sakinleri "klima soğutmuyor", "sızıntı var" gibi taleplerini portaldan açar. REQUESTER rolü ile çalışırlar. SLA bağlantılı olduğu için hızlı triaj kritiktir.

## Cleaning ve Soft Services

Hard FM'in yanında soft services (temizlik, güvenlik, peyzaj) tarzı dış kaynaklı operasyonlar için ayrı bir modül. Outsource servis sağlayıcı KPI'sı takip edilir, müşteri memnuniyeti anketi entegre edilir.

## Energy Management

Aylık tüketim takibi (elektrik, su, doğalgaz). Yıllık enerji denetimi gereklilikleri (ISO 50001), "energy KPI" widget'ı ile m² başına tüketim trendi takibi.

---

```yaml
slug: sector-transportation
title: Lojistik / Ulaştırma Sektörü
part: SECTOR
sectorTag: TRANSPORTATION
version: 4.0.0
```

# 25. Lojistik (Transportation)

## Kapsam

Karayolu lojistik, filo yönetimi, kargo şirketleri. Genellikle "depo + filo" modeli — merkez depo bir tesis, araçlar bu tesisin asset'i veya her bölge ayrı tesis.

## Araç Asset Yönetimi

Plaka, şasi numarası, marka/model, motor tipi, yıl, ruhsat bilgisi. Lastik takibi (her lastik ayrı asset, kalıp/yerleştirme/değişim geçmişi). Aks ağırlığı sınırları, kabin koltuk konfigürasyonu.

## KM Tabanlı PM

Karayolu araçlarında saat değil km kritik. PM'ler "Her 10000 km'de bir filtre", "Her 30000 km'de servis A", "Her 60000 km'de transmission". KM girişleri günlük olarak şoför veya merkez tarafından girilir.

## Tachograph Verisi

AB ve birçok ülkede şoför sürüş saatleri ve dinlenme süreleri tachograph cihazıyla kayıt edilir, düzenli rapor zorunluluğu. Neryth tachograph veri import desteği (kart okuyucu çıktısı) sunar — sürüş saati ihlali olduğunda otomatik uyarı.

## Lastik Yönetimi

Lastik bakım masraflı, doğru takiple yıllık yüzdelik tasarruf. Her lastiğin DOT numarası, monte tarihi, montaj km, rotasyon kayıtları, kalan diş derinliği ölçümleri. Erken aşınma trendi tespit edilirse ön düzen veya hava basıncı problemi araştırılır.

## Yakıt Kayıt ve Ekonomi

Her dolum km, miktar, fiyat ile kayıt edilir. Araç bazında km/litre trendi tutulur — anormal düşüş arıza belirtisi olabilir (yağ yakma, fren yapışması, lastik basıncı).

## Sigorta ve Ruhsat

Her aracın trafik sigortası, kasko, muayene tarihi, vergi ödemesi takibi. Yenileme öncesi otomatik uyarı, geç kalanlar için saha çıkışı engelleme opsiyonu.

## Filoda Özelleşmiş Sertifikalar

ADR (tehlikeli madde taşıma) sertifikası, kamyon şoförü E/F sınıfı ehliyeti, SRC (Sürücü Mesleki Yeterlilik), psikoteknik raporu. Her sertifika sahibi şoföre bağlanır, sona erme uyarıları otomatik.

## Filo KPI

km bazında bakım maliyeti, yakıt ekonomisi, on-time delivery, downtime per vehicle, accident rate. Yöneticinin günlük takip ettikleri.

---

```yaml
slug: sector-energy
title: Enerji Sektörü
part: SECTOR
sectorTag: ENERGY
version: 4.0.0
```

# 26. Enerji (Energy)

## Kapsam

Elektrik üretim (termal, hidro, rüzgar, güneş, nükleer dışı), iletim ve dağıtım, doğalgaz operatörleri. Her santral/saha bir tesis.

## Asset Hiyerarşisi

Santral → Birim (Unit 1, Unit 2) → Sistem (turbine, generator, boiler/reactor, balance of plant) → Komponent. Bir rüzgar çiftliği için: çiftlik → türbin → komponent (gear, generator, blade, controller).

## Çevirici/Trafo Yönetimi

Trafo yağı analizi (dissolved gas analysis — DGA) periyodik olarak alınır, sonuçlar PM'e bağlanır. Kritik bulgular (asetilen artışı, hidrojen yüksekliği) trend grafiğinde takip, eşik aşımı corrective WO tetikler.

## Türbin Bakımı

Rüzgar türbinleri: yıllık major service, 6-aylık minor, condition monitoring (vibrasyon, sıcaklık) trend takibi. Tower climbing güvenlik kuralları sıkı, her tırmanış WO'ya bağlanır, sertifika kontrolü zorunlu.

Termal türbinler: Class A/B/C inspection takvimleri, hot section component değişimi (blade, vane), serial number tracking.

## SCADA Entegrasyonu

Çoğu enerji tesisi SCADA sahibidir, alarm/trip data Neryth'e push edilebilir. Trip event WO açar, root cause analysis süreci start eder. Düzenleyici raporlama (NERC, RTU) için event log saklanır.

## Outage Management

Planlı bakım için "outage" pencereleri kritik. Coordinated outage planning — tesis dışında etkilenen sistemleri (örneğin hat indi, başka biri yedek devreye girmeli) bilgilendirme zamanlaması. Outage başlangıç/bitiş, gerçek vs planlanan çalışma kapsamı.

## Sertifika ve Düzenleyici

Operasyon lisansı, çevre izinleri, emisyon raporları, NERC CIP (Critical Infrastructure Protection — kuzey amerika), GDPR ve sektör spesifik veri koruma. Her sertifika için yenileme PM'i.

## Predictive Maintenance Use-Case

Vibrasyon, sıcaklık, akım imzası gibi düzenli ölçümlerden erken arıza tespiti — maintenance assistant trend analizi yapar, anomaly tespit edip uyarı verir. Bu, klasik PM'in üstüne fazlalık değer.

## Güvenlik ve LOTO

Lockout/tagout (kilitleme/etiketleme) prosedürleri her elektrik veya yüksek-enerji ekipman bakımında zorunlu. Checklist'lerde LOTO adımları imza ve fotoğraf zorunlu. Permit-to-work entegrasyonu enerjide hayat kurtaran disiplin.

---

```yaml
slug: sector-telecommunications
title: Telekomünikasyon Sektörü
part: SECTOR
sectorTag: TELECOMMUNICATIONS
version: 4.0.0
```

# 27. Telekomünikasyon (Telecom)

## Kapsam

Mobil operatör baz istasyonu (BTS), kule sahibi şirketler, sabit hat operatörleri, fiber omurga şirketleri, ISP'ler. Her saha (kule, dağıtım merkezi, OLT lokasyonu) bir tesis.

## Asset Hiyerarşisi

Saha → Sistem (RF, transmission, power, environmental) → Komponent. Saha tipik olarak 4-5 ana sistemden oluşur: anten/RF, BTS/RAN equipment, fiber/microwave transmission, AC/DC power + battery, environmental (HVAC, security, fire).

## Saha Erişim Yönetimi

Telekom sahaları genellikle uzakta, dağ tepesinde, çatılarda. Saha erişimi planlama gerektirir: anahtar/permit, security escort, hava koşulu, climber sertifikası. Her saha ziyareti WO'ya bağlanır.

## Kule Tırmanışı

Tower climbing için certified climber (örneğin TIRAP), düşme önleme ekipmanı, daily inspection. Her tırmanış öncesi pre-climb risk assessment, sonrası post-climb check. Sertifika sona ermiş climber'a tırmanış izni vermez.

## RF Performans

KPI'lar: drop call rate, call setup success rate, handover success rate, throughput. KPI eşiği aşıldığında otomatik alarm, root cause analysis (cell capacity, interference, hardware fault).

## Power Sistemi

DC plant ve battery bank kritik — mains kesilirse battery 4-8 saat dayanmalı. Battery health (capacity test, voltage, temperature) düzenli kontrol. UPS, jeneratör bakım programı.

Generator load test aylık, fuel level haftalık kontrol. Diesel arızası saha komple offline yapar.

## Fiber ve Transmission

OTDR (Optical Time Domain Reflectometer) trace'leri belge olarak saklanır. Yeni fiber kurulumda baseline alınır, sonraki bakım/onarımda karşılaştırılır. Transmission ekipman yedek konfigürasyonu kayıt altında.

## Düzenleyici ve Lisans

Spectrum lisans, BTS izni, EMF emission limitleri, çevresel izinler. Periyodik EMF ölçümü (her 1-2 yıl), rapor yetkili makama. Site grounding test yıllık.

## Site Sharing ve Eşit Erişim

Çoklu operatörün aynı kuleyi paylaştığı durumlarda erişim ve değişiklik koordinasyonu. Bir operatörün ekipmanı diğerine etki ediyorsa müzakere ve değişim planlaması.

---

```yaml
slug: sector-agriculture
title: Tarım Sektörü
part: SECTOR
sectorTag: AGRICULTURE
version: 4.0.0
```

# 28. Tarım (Agriculture)

## Kapsam

Büyük tarım işletmeleri, kooperatifler, sera operatörleri, hayvan çiftlikleri. Her çiftlik/işletme bir tesis, içindeki makine ekipmanı asset.

## Asset Tipleri

Traktör, biçerdöver, pulluk, ekim makinesi, sulama sistemi, sera HVAC, hayvan barınağı havalandırma, yem dağıtım hattı, soğuk hava deposu.

## Sezonluk Bakım

Tarım sektörünün en farklı yanı: yoğun sezon (hasat, ekim) öncesi ekipmanın hazır olması kritik. Pre-season check programları sektör preset'iyle hazır gelir — hasat öncesi 30 gün, ekim öncesi 14 gün, vb. Geçtiyseniz sezonu kaçırırsınız.

## Saat ve Akr Tabanlı PM

Çoğu tarım makinesinde "engine hour" sayacı var, ek olarak "akr" veya "hektar" işlenmiş alan tutulur. PM'ler her iki metriğe bağlanabilir: "Her 100 saatte" veya "Her 50 hektarda" — hangisi önce gelirse.

## Sulama Sistemi

Damla sulama, yağmurlama, merkez pivot. Pompa, motor, valve, filtre. Su kaynağı (kuyu, gölet, kanal) durumu (debi, su seviyesi). Aylık temizlik, sezonluk kontrol.

## Sera Yönetimi

Sıcaklık, nem, CO2, ışıklandırma kontrolü. Aktarım sistemleri, gölgeleme perdeleri, soğutma evaporatif paneller. BMS varsa entegrasyon, yoksa günlük log.

## Hayvan Çiftliği

Süt sağım sistemi (sağım üniteleri günlük temizlik), yem hazırlama ve dağıtım hattı, gübre yönetim sistemi. Veteriner randevuları ve aşılama takvimleri (zorunlu ek modül).

## Düzenleyici

Tarım kimyasal kullanımı (Pesticide Application License), organik sertifika, hayvan refah sertifikası, GAP (Good Agricultural Practice). Her sertifika ve kayıt altında.

---

```yaml
slug: sector-construction
title: İnşaat Sektörü
part: SECTOR
sectorTag: CONSTRUCTION
version: 4.0.0
```

# 29. İnşaat (Construction)

## Kapsam

İnşaat müteahhitleri, geçici şantiyeler, sürekli şantiye ekipman parkı, makine kiralama şirketleri. Her şantiye bir tesis (geçici, proje süresi kadar), makine kiralama merkezleri ayrı tesis.

## Şantiyenin Geçici Doğası

Şantiye uzun ömürlü değil — proje 6-24 ay, sonra makine başka şantiyeye taşınır. Tesis "geçici" olarak işaretlenir, proje bitince arşivlenir, içindeki asset'ler diğer tesise transfer edilir.

## Asset Tipleri

Vinç (kule, mobil), ekskavatör, dozer, beton mikseri, jeneratör, kompresör, scaffold, formwork. Iş güvenliği ekipmanları (kişisel koruyucu, yangın söndürücü).

## Saatlik Bakım

İnşaat makinaları çalışma saati tabanlı PM kullanır. Ekskavatör her 250 saatte yağ değişim, her 1000 saatte hidrolik filtre. Operatörler günlük saat girer.

## Kira ve Sahip Olma

Makine sahipliği karışık — bazıları satın alınmış, bazıları kiralık (operator dahil veya değil). Kiralık makinanın kira sözleşme süresi takip edilir, dönüş tarihinden önce bakım koordinasyonu.

## Şantiye Güvenliği

Permit-to-work, daily toolbox talk kayıtları, near-miss reporting, incident investigation. Iş güvenliği müfettişine sunulan rapor template'leri sektör preset'iyle gelir.

## Forman Akışı

Şantiye foremanı (formen) günlük raporlar tutmalı: hava durumu, kaç saat çalışıldı, hangi makinalar kullanıldı, kaç kişi sahadaydı, varsa kazalar. Bu daily log ileride proje yönetiminde delay claim'lere kanıt olur.

## Sertifika

Vinç operatörü sertifikası, scaffolding inspector sertifikası, yüksekte çalışma sertifikası, asbest farkındalık eğitimi. Her sertifikalı kişi sisteme kaydedilir.

---

```yaml
slug: sector-water-wastewater
title: Su ve Atık Yönetimi Sektörü
part: SECTOR
sectorTag: WATER_WASTEWATER
version: 4.0.0
```

# 30. Su & Atık Su (Water & Wastewater)

## Kapsam

Belediye su işletmesi, atık su arıtma tesisleri, içme suyu arıtma, dağıtım şebekesi, endüstriyel su işleme. Her tesis (arıtma istasyonu, terfi merkezi, depo, vana odası) ayrı tesis.

## Asset Hiyerarşisi

Tesis → Proses (clarification, filtration, aeration, disinfection) → Ekipman (pump, blower, filter, basin, controller).

## Pompa Bakımı

Su sektörü "pompa-yoğun". Centrifugal, positive displacement, submersible pompalar. Vibration analysis, oil analysis, motor current signature ile predictive bakım. Yedek pompa rotation programı (lead/lag/standby).

## Su Kalite Veri

İçme suyu için klor seviyesi, türbidite, pH, mikrobiyolojik testler — günlük/haftalık takip, düzenleyici eşikler, eşik aşımı corrective action. Atık su için BOD, COD, TSS, ammonia — deşarj limitleri.

## Şebeke Yönetimi

Dağıtım şebekesinde valve exercising programı (her vananın yıllık aktive edilmesi), hydrant inspection (yangın hidrantları), leak detection. SCADA entegrasyonu büyük operasyonlarda standart.

## Düzenleyici Uyum

EPA (US), su çerçeve direktifi (AB), yerel düzenlemeler. Discharge permit limitleri, monthly reporting. Permit aşımı ciddi cezalara, hatta operasyon durdurmaya neden olabilir.

## Acil Durum Müdahalesi

Boru patlaması, pompa arızası gibi durumlar SLA çok sıkı (4-8 saat içinde devreye girme). On-call rotation, hızlı triaj, otomatik dispatcher.

## Çevresel İzleme

Tesis çevresinde gürültü, koku, çamur depolama. Komşu şikayetleri sistemde kayıtlı tutulur, trend analizi sosyal kabul açısından kritik.

---

# Part 3 — Bakım Best Practices

---

```yaml
slug: cmms-maturity
title: CMMS Olgunluk Modeli
part: BEST_PRACTICE
version: 4.0.0
```

# 31. CMMS Olgunluk Modeli

## Beş Aşama

Bakım organizasyonları olgunluk seviyelerinde gezer:

**Aşama 1 — Reaktif** (Run-to-failure): Arızalanmadan önce dokunma. Yangın söndürme tarzı, plansız, kaotik. Maliyet en yüksek, downtime en yüksek.

**Aşama 2 — Planlı** (Planned/Preventive): Takvim tabanlı PM, dokümante prosedürler. Aksiyon önceden bilinir ama veri minimal. Çoğu organizasyon burada başlar.

**Aşama 3 — Proaktif** (Condition-based): Ölçümlere ve ekipman durumuna göre bakım. Gereksiz PM atlanır, gerçekten gereken bakım önceden tespit edilir. Yıllık %15-30 maliyet azaltma görülebilir.

**Aşama 4 — Predictive** (Veri-Tabanlı): Trend analizi, anomaly detection, makine öğrenmesi ile arıza öngörüsü. Neryth'in maintenance assistant'ı bu seviyenin başlangıcına yardım eder.

**Aşama 5 — Reliability-Centered** (RCM): Asset bazında kritiklik, FMEA (Failure Mode and Effects Analysis), her ekipmanın bakım stratejisi optimize. Havacılık ve nükleer dünyasının seviyesi.

## Neryth Hangi Seviyeye Götürür

Neryth doğru kullanılırsa Aşama 2'den 4'e kolayca taşır. Veri toplama disiplini (running hours, checklist sonuçları, parça kullanımı, downtime nedenleri) Aşama 3'ün temelini atar. AI assistant trend analizi Aşama 4'e geçişte yardım eder. Aşama 5 organizasyon kültür değişimi gerektirir, sadece yazılım yetmez.

## Geçişin İlk Adımları

Bir organizasyon Reaktif'ten Planlı'ya geçerken sık yaptığı hatalar:

1. **Aşırı PM:** Her makineye sıkı program → kapasite yetmez, geç kalanlar artar, SLA bozulur.
2. **Genel şablon:** Üreticinin önerdiği aralıkları aynen uygula → bazı kullanımlar farklı, bazı PM'ler gereksiz.
3. **Verisiz iyileştirme:** Tahmine göre PM aralığı değiştirme → yanlış optimize.

Doğru sıralama: minimum başla (sadece kritik asset'ler için PM), 6 ay veri topla, trend analiz et, sonra optimize et ve genişlet.

## Olgunluk Ölçümü

Şirket olgunluğu objektif olarak ölçülebilir:

- Schedule compliance: <%50 = Aşama 1, %50-80 = Aşama 2, >%80 = Aşama 3+.
- PM oranı: WO'ların yüzde kaçı PM (planned)? <%30 = Reaktif, %50+ = Planlı, %70+ = Proaktif.
- MTBF trendi: artıyor mu (iyileşen reliability)? Sabit mi? Düşüyor mu (kötüleşme)?
- Stok turn rate: aylık parça turnover. Çok yüksek = aşırı stok; çok düşük = sürekli plansız acil sipariş.

Bu metriklerle hedef belirler, ilerlemenizi takip edersiniz.

---

```yaml
slug: pm-strategy
title: PM Strateji Kurulumu
part: BEST_PRACTICE
version: 4.0.0
```

# 32. PM Strateji Kurulumu

## Neyi PM'e Almalı

Tüm asset'lere PM atamak ne mantıklı ne ekonomik. Doğru filtreleme:

**Kritiklik analizi:** Asset arızası organizasyona ne kadar zarar verir? "Production critical" (üretim durur), "Safety critical" (insan hayatına etki), "Environmental critical" (çevre yasası ihlali) etiketleri. Bunlar mutlaka PM kapsamında olmalı.

**Yeniden tasarım kuralı:** "Eğer bu cihaz arızalanırsa fark ederim ve hızla değişebilirim" durumlarda PM yerine "run-to-failure" bilinçli kararı verilebilir. Her cihaz PM'e değer.

**Maliyet/fayda:** PM maliyeti < beklenen plansız arıza maliyeti × arıza olasılığı. Hesap basit olmasa da yön gösterir.

## PM Aralığı Belirleme

Aralık seçim kaynakları:

1. **Üretici önerisi** — başlangıç noktası ama kalibre edilmeli. Üretici muhafazakar tarafa çeker.
2. **Sektör best practice** — denizcilik klas kuralları, havacılık check programları gibi standartlaşmış aralıklar.
3. **Geçmiş arıza verisi** — şu cihaz son 3 yılda 500 saatte arızalanıyor → PM aralığı 400 saat olsun (bir kademe altta).
4. **Risk-tabanlı düzeltme** — kritiklik yüksekse muhafazakar (sık), düşükse rahat (seyrek).

Aralık zaman içinde optimize edilir — her PM sonrası "iş gerçekten gerekli miydi, fazla mı erkenden yapıldı, az mı geç kalındı" değerlendirilir.

## Job Plan ve Checklist

Her PM'in ne yapılacağı net olmalı: hangi adımlar, hangi sıra, hangi ölçümler, hangi parçalar. Belirsiz "bakım yap" PM'i teknisyenin yorumuna kalır, tutarsızlık doğurur.

İyi job plan içeriği: hazırlık adımları, güvenlik (LOTO), gerçek iş, kalite kontrol, temizlik, dokümantasyon. Her adım için tahmini süre.

## Kapasite Planlama

PM programı sahanın gerçek kapasitesine göre tasarlanmalı. Eğer haftada 200 PM saatlik iş üretiyorsa ve ekibin haftalık kapasitesi 150 saatse, %50 PM sürekli geç olacak. Ya kapasite arttırılır (eklenmiş teknisyen, dış kaynak), ya PM aralığı uzatılır.

Neryth'te PM Takvim widget'ı yığılmaları görsel gösterir — ay sonu yığılma varsa erken/geç kaydırarak dengele.

## PM'in Lifecycle'ı

PM'ler statik değildir. Asset yenilendiğinde, üretim hızı arttığında, çalışma koşulu değiştiğinde PM revizyonu gerekli. Yıllık PM review (Reports → PM Effectiveness) — hangi PM'ler hep "her şey iyi durumda" çıkıyor? Hangileri hep "bulgu var"? Birinciler aralık uzatılır, ikinciler kısaltılır veya kapsam genişletilir.

## PM Görmezden Gelme Kültürü

Sıkça karşılaşılan problem: teknisyen PM checklist'ine "tamam" işaretler ama gerçekte tüm adımları yapmamıştır. Bunu önlemek için: fotoğraf zorunluluğu, ölçüm girişi (numerik veri yalan söyletmez), random spot-check denetimleri. Düzenleyici ortamlarda (havacılık) zorunlu, ama her sektörde disiplin için faydalı.

---

```yaml
slug: risk-based-maintenance
title: Risk-Tabanlı Bakım (RCM ve Kritiklik)
part: BEST_PRACTICE
version: 4.0.0
```

# 33. Risk-Tabanlı Bakım

## Kritiklik Puanlaması

Her asset için kritiklik puanı hesaplanır — tipik formula:

**Kritiklik = Frekans × Şiddet**

veya daha detaylı:

**Kritiklik = Frekans × Şiddet × Tespit zorluğu** (FMEA RPN — Risk Priority Number).

- **Frekans:** Bu cihaz ne sıklıkla arızalanır? (1 = nadir, 10 = sık)
- **Şiddet:** Arızanın etkisi ne? (1 = ihmal edilebilir, 10 = felaket)
- **Tespit:** Arıza ortaya çıkmadan tespit zor mu? (1 = açık görünür, 10 = gizli kalır)

Yüksek RPN → öncelikli bakım/iyileştirme.

## RCM (Reliability-Centered Maintenance) Adımları

1. **Sistem seçimi:** Hangi asset/sistem analiz ediliyor.
2. **Fonksiyon tanımı:** Bu cihaz ne yapar? Performans gereksinimleri.
3. **Functional failures:** Hangi şekilde fonksiyonu yerine getirememesi?
4. **Failure modes:** Her failure'ın nedenleri (hangi parça, neden bozulur).
5. **Effects:** Her failure mode'un etkileri (üretim, güvenlik, çevre).
6. **Logic decision tree:** Bu failure mode için en uygun bakım stratejisi nedir?
   - Time-based PM
   - Condition-based monitoring
   - Run-to-failure (kabul edilebilirse)
   - Yeniden tasarım (kritikse ve mevcut bakımla yönetilemiyorsa)

## Pratik Kritiklik Etiketleri

Karmaşık RCM yapmayan organizasyonlar için basit etiketler yeterli:

- **A (Critical):** Arıza durumunda hemen üretim/operasyon durur, can/çevre risk. Her zaman PM, redundancy, hot spare.
- **B (Important):** Arıza önemli ama bekletilebilir 24-48 saat. Standart PM, normal yedek.
- **C (Standard):** Plansız çıkar, hızla değiştirilir, etki sınırlı. Reaktif yaklaşım kabul edilebilir.

Asset'in kritiklik etiketi listede kolonlanır, raporlarda öncelikleri görselleştirir.

## FMEA Çalıştayı

Yeni bir tesis kurarken veya ciddi sorun yaşadığınızda FMEA çalıştayı yapılır — bakım, üretim, güvenlik, mühendislik temsilcileri bir araya gelir, asset asset failure mode'ları ortaya konur. Sonuç: PM stratejisi, iyileştirme planı, eğitim ihtiyacı.

Neryth'te FMEA notes alanı her asset için tutulabilir, "yaşayan doküman" olarak güncel kalır.

## Risk-Bazlı Stok

Risk yaklaşımı stok yönetimine de uygulanır. Critical asset için critical spare stoğu: yedek pompa, yedek motor, yedek control board hazır. Maliyetlidir ama plansız çıkışta saatler değil dakika içinde swap.

C-tier asset için tutmaya değmez — distribütörden 2-3 günde gelir, o sürede bekletilebilir.

---

```yaml
slug: predictive-fundamentals
title: Predictive Maintenance Temelleri
part: BEST_PRACTICE
version: 4.0.0
```

# 34. Predictive Maintenance Temelleri

## Predictive vs Preventive

Preventive (önleyici) takvim/saat tabanlıdır — "her 250 saatte yağ değişir". Predictive (öngörülü) duruma tabanlıdır — "yağda metal partikül artıyor, 50 saat içinde değişmeli".

Predictive önemli avantajlar sunar: gereksiz bakım yapılmaz, gerçekten gerekli olduğunda yapılır. Ama veri toplama disiplini ve analiz yeteneği gerekir.

## Yaygın Kondisyon Göstergeleri

**Vibrasyon analizi** — pompa, motor, fan için altın standart. FFT analizi ile bearing arızası, misalignment, balansızlık tespit edilir. ISO 10816 vibrasyon eşik standartları.

**Yağ analizi** — eski yağda metal partikülleri (aşınma), su (kontaminasyon), viskozite değişimi. Periyodik laboratuvar analizi (3-6 ayda bir).

**Termografi** — kızılötesi kamera ile sıcak nokta tespiti. Elektrik panelleri, motor bearing, mekanik bağlantılar. Yıllık tarama ile gözükmeyen sorunlar yakalar.

**Akım imzası analizi (MCSA)** — motor akımı dalga formundan rotor bar kırığı, eksen problem, yataklama tespiti. Kullanışlı çünkü motor sökülmeden, çalışırken yapılır.

**Ultrasonik** — kavitasyon, kaçak, yataklama erken aşamasında tespit. Düşük maliyetli, hızlı.

**Performans trend** — pompa debisi, kompresör verim oranı, türbin output trend. Düşüş arızanın erken belirtisi.

## Trend Threshold ve Alarm Eşikleri

Her kondisyon göstergesi için "iyi", "uyarı", "kritik" eşikleri tanımlanır. Eşikler:

- **Üretici/sektör standardı** — başlangıç noktası.
- **Baseline:** İdeal koşulda ölçüm — örneğin yeni montajda vibrasyon 1.0 mm/s. Trend bunun üstüne çıkıyor mu?
- **Empirik:** Tarihsel veriden — bu cihaz daha önce 4.0 mm/s'da arızalanmıştı, eşik 3.5'e ayarlanır.

Eşik aşımı corrective WO tetikler, normal aralıklara dönüş "izlenmeye devam".

## Predictive Programı Kurmak

Sıralama:

1. **Kritik asset'lerle başla** — Pareto: %20 asset'in %80 risk taşır.
2. **Bir göstergeyle başla** — vibrasyon en bilinen, kabaca pompa/motor/fan'a uygulanabilir.
3. **Veri topla, baseline kur** — 3 ay düzenli okuma.
4. **Trend analizi yap** — anomalileri etiketleyip soruştur.
5. **PM aralıklarını kalibre et** — predictive göstergesi normalse PM aralığını uzat.
6. **Genişlet** — diğer göstergeler (yağ, termografi), diğer asset'ler.

## Neryth'in Maintenance Assistant Rolü

Neryth'in AI maintenance assistant geçmiş veriden trendi yakalar, anomali işaretler, soruları doğal dilde cevaplar. "Pompa P-001'in vibrasyon trendi son 30 günde nasıl?", "Hangi makinenin son 6 ayda en çok arızalandı?" gibi sorular hızlı analiz sağlar.

Tam predictive seviye için özelleşmiş yazılım (vibrasyon analizi yapan FFT software) hâlâ kullanılır. Neryth onun yerine geçmek için değil, organizasyon-çapı gözlem ve karar destek için.

---

```yaml
slug: kpis
title: Bakım KPI'ları
part: BEST_PRACTICE
version: 4.0.0
```

# 35. Bakım KPI'ları

## Temel KPI Seti

Aşağıdaki KPI'ları takip edersiniz:

**MTBF (Mean Time Between Failures)** — bir asset arızadan sonra ortalama kaç saat / gün çalışıyor? Yüksek = güvenilir. MTBF iyileşmesi reliability iyileştirme programının başarı göstergesidir.

**MTTR (Mean Time To Repair)** — arıza tespit edildikten kapanışına kadar ortalama süre. Düşük = hızlı müdahale. Repair süresi içinde "Diagnostics", "Wait for parts", "Actual repair", "QA" alt bileşenleri analiz edilir.

**Schedule Compliance** — planlanan PM'lerin yüzde kaçı zamanında tamamlandı? %90+ world-class. Düşükse kapasite veya planlama problemi.

**PM Compliance** — toplam WO'larda PM oranı. %70-80+ proaktif organizasyon göstergesi.

**Backlog** — açık WO sayısı veya saat-cinsinden. Çok yüksek backlog kapasite eksikliği veya işlerin uzun süre bekletildiği anlamına. Trend takibi önemli — büyüyor mu küçülüyor mu?

**Wrench Time** — teknisyenin zamanının yüzde kaçı gerçekten alet kullanıyor (bekleme, gezme, dokümantasyon değil). Endüstri ortalaması %35-40, hedef %50-55.

**Cost per Asset / per WO / per Hour** — finansal verim. Trend analizi.

**Stock Turn Rate** — yıllık parça çıkış / ortalama stok. Çok yüksek = az stok, çok düşük = aşırı stok.

## Hedef Belirleme

Sektöre göre hedef farklı:

- Havacılık: schedule compliance %95+, sektörde norm.
- Üretim: OEE %85+ world-class.
- Genel sanayi: MTBF iyileşme yıllık %5-10 hedefi.
- Stok turn: 4-6 (4 ayda bir tüm stok dönüyor).

İlk yıl hedef koyulur, gerçekleşmeye göre kalibre edilir. Aşırı agresif hedef hayal kırıklığı, düşük hedef vasatlık doğurur.

## KPI Dashboard

Yöneticiler için KPI dashboard:

- Üst seviyede 4-6 ana KPI kartı (renk + trend ok).
- Tıklayınca alt detay grafiği.
- Anormal trend alarm'ı.
- Hedef vs gerçek karşılaştırma.

Aylık review meeting'de bu dashboard merkezde — KPI altındaki sapmaların sebepleri konuşulur, aksiyon planı çıkar.

## KPI Manipülasyonu

Eski sistemlerin iyi bilinen problemi: KPI ölçülmeye başlandığında ekipler "KPI'i optimize etmek" için iş kalitesi feda edilir. "MTTR düşük tutmak için yarım yamalak onarım yap, sonra gene arızalansın". Bu kısa vadeli kazanım uzun vadede kayıp.

Korunma: Birden fazla KPI birlikte takip et. MTTR düşerken MTBF ve repeat failure rate izle. Sadece tek metriğe optimize edilemez, sistemin kalitesi izlenir.

## KPI Toplantı Disiplini

Aylık bir saat KPI toplantısı, üst yönetim katılımı, trend hatlı sapmalar tartışılır. Toplantı çıktısı: 3-5 aksiyon, sahip + tarihiyle. Sonraki toplantı gözden geçirilir. Disiplin olmazsa KPI raporu ölü doküman olur.

---

```yaml
slug: team-effectiveness
title: Ekip Verimliği
part: BEST_PRACTICE
version: 4.0.0
```

# 36. Ekip Verimliği

## Wrench Time Disiplini

Endüstri çalışmaları teknisyenin günün sadece %35-40'ını gerçekten alet kullanarak geçirdiğini gösterir. Geri kalan: gezme, parça arama, dokümantasyon, bekleme, mola. Wrench time'ı %50'ye çıkarmak %30+ kapasite kazancı demek — yeni kişi almadan iş kapasitesi büyütür.

## İş Kit (Work Kit) Hazırlama

PM ve büyük WO'lar için planner ekibi gerekli parça, alet, dokümantasyon, izinleri önceden hazırlar. Teknisyen gelince doğrudan iş başlar. Eski model: teknisyen kendi malzemesini topluyor — bu sürede bekliyor.

Neryth'te bir WO için BOM ile parça otomatik öneri, depo lokasyonu, gerekli alet listesi job plan'da net görünür.

## Mobil Tabletle Saha Çalışması

Eldeki PDF manuelle saha gezerken arıza analizi yapmak yerine, tablette WO açma + checklist + fotoğraf + manuel sorgulama tek araçta yapılır. Geri ofise dönüş gereksiz. Bilgi anlık güncel.

## Ekip Skill Matrisi

Her teknisyenin yetkinlik haritası: hangi sertifika, hangi makineye bakabilir, hangi konuda uzman, hangi konuda gelişmesi gerek. Atama kararlarında "en uygun kişi" bu matrise göre seçilir. Eğitim ihtiyaçları otomatik çıkar (bu yıl 5 kişi X eğitim almalı).

## Cross-Training

Tek kişiye bağımlı kritik bilgi tehlikelidir. Kritik beceriler için en az 2 kişi olmalı. Cross-training programı yıllık planda. Neryth'te bir teknisyenin yaptığı bir iş türünden başkasını shadow ile öğrenmesi training kaydı olarak girebilir.

## Vardiya Devri (Shift Handover)

Vardiya değişiminde 15-30 dk handover ritüeli — devam eden işler, beklemede olanlar, dikkat edilecekler. Sözlü değil, yazılı/sistemde. Neryth'te shift end report otomatik üretilir, sonraki vardiya açtığında gözünün önüne gelir.

## Daily Standup / Tier Meeting

Sahada 10-15 dk günlük standup: bugünkü öncelikler, dün karşılaşılan engeller, bugün gerekli destek. Yöneticiler için tier meeting (hat → bölge → tesis → şirket) bilgi yukarı doğru kademe akar.

## Hatalardan Öğrenme Kültürü

Her büyük arıza/incident sonrası blameless postmortem (suçlamasız analiz). Süreç, sistem, eğitim eksiklikleri tartışılır, kişi suçlanmaz. Aksiyon planı çıkar, takip edilir. Bu kültür olmazsa insanlar arıza saklar, aynı arıza tekrar yaşanır.

---

```yaml
slug: documentation-discipline
title: Dokümantasyon Disiplini
part: BEST_PRACTICE
version: 4.0.0
```

# 37. Dokümantasyon Disiplini

## Ne Saklanır

Bakım organizasyonu için kritik dokümanlar:

- **Üretici manuelleri** — orijinal PDF, parça katalog, servis kılavuzu.
- **As-built çizimler** — proje veya yenileme sonrası gerçek konfigürasyon.
- **P&ID, single line diagram** — proses tesisleri ve elektrik için.
- **Bakım prosedürleri (SOP)** — tesis-spesifik yapım talimatları.
- **Risk değerlendirmeleri ve permit-to-work** kayıtları.
- **Test sertifikaları** — basınç testi, elektrik test, kalibrasyon raporu.
- **Sertifikalar** — yasal zorunlu (Bölüm 13'te işlendi).
- **Eğitim kayıtları** — kim ne zaman hangi eğitimi aldı.
- **Audit raporları** — iç ve dış denetim sonuçları.

## Versiyon Yönetimi

Doküman güncellendikçe versiyon eklenir, eski versiyon arşivlenir. Geriye dönük "o zaman hangi versiyon kullanılıyordu" sorusu cevaplanabilmeli — özellikle düzenleyici denetimlerde.

Neryth'te manuel modülü versiyon desteği sunar. Doküman güncellendiğinde "yeni versiyon yükle" ile eski korunur.

## Sürdürülebilir Klasör Yapısı

Doküman organizasyon sistemi her yerde aynı: tesis → asset → kategori. "Tesis A → Pompa P-001 → Manuel" bütün organizasyonda tutarlı.

Adlandırma standardı: `{asset-kod}_{tip}_{tarih}_{versiyon}.pdf`. Otomatik metadata ile aranabilir.

## Audit Trail

Düzenleyici sektörlerde "kim ne zaman değiştirdi" kritik. Neryth'in audit log'u her doküman erişimi/değişikliği kaydeder. Bir manuel görüldüyse "X kişi şu tarihte X manuelini açtı" log'u 90+ gün saklanır.

## Bilgi Aktarımı

Çalışan ayrılırsa bilgisi gitmemeli. Tribal knowledge (insanların kafalarında olan bilgi) sürekli dokümantasyona düşürülmeli — özel SOP'lar, makine düzeyinde notlar, common workaround'lar. Neryth manuelleri ve as-built çizimleri merkezi tutarken, "tribal" notlar asset detay sayfasındaki "Notes" alanında veya AI assistant'ın öğrendiği bilgi olarak korunur.

## Standart Şablonlar

Tekrarlayan iş türleri için standart şablon: yeni asset commissioning checklist, decommissioning checklist, project closeout report, root cause analysis template. Settings → Şablonlar menüsünden yönetilir, herkes aynı şablonla çalışır.

## Compliance Pack

Düzenleyici denetim öncesi tüm dokümantasyonun derli toplu olması gerekir. Reports → Compliance Pack ile tarih aralığı + tesis seçilir, ZIP olarak indirilir: tüm WO'lar PDF olarak, sertifikalar, audit raporları, eğitim kayıtları. Denetimden geçmek dakikalık iş yerine saatlik haz hazırlık olur.

---

# Part 4 — Troubleshooting ve SSS

---

```yaml
slug: troubleshoot-login
title: Giriş ve Hesap Sorunları
part: TROUBLESHOOTING
version: 4.0.0
```

# 38. Giriş ve Hesap

## Şifremi Unuttum

`https://app.neryth.com/login` sayfasındaki "Şifremi Unuttum" bağlantısına tıklayın, e-posta adresinizi girin. 5 dakika içinde sıfırlama bağlantısı içeren e-posta gelir, bağlantı 1 saat geçerlidir.

E-posta gelmiyorsa: spam klasörünü kontrol edin, e-posta adresini doğru girip girmediğinizden emin olun, hâlâ yoksa şirket ADMIN'i ile iletişime geçin (manuel reset yapabilir).

## E-posta Doğrulama Bekliyor

Yeni hesap oluşturduysanız e-posta doğrulama bağlantısı 24 saat geçerli. Süresi dolduysa "Yeniden Gönder" tuşuyla yeni link talep edin. Hâlâ gelmiyorsa kurumsal e-posta filtreleri Neryth gönderilerini kesiyor olabilir — IT departmanına `noreply@neryth.com` adresini izin listeye eklemesini söyleyin.

## İki Faktörlü Doğrulama (2FA) Sorunları

Telefonunuza erişiminiz yoksa 2FA kodlarını üretemezsiniz. Çözüm yolları:

1. **Backup kodları:** İlk 2FA kurulumunda verilen 10 backup kod var mı? Birini kullanın, sonra cihaz yeniden bağlayın.
2. **Yedek cihaz:** Authy gibi multi-device uygulama kullanıyorsanız başka cihazdan kod alın.
3. **Reset:** Hiçbiri çalışmazsa şirket ADMIN'inize ulaşın, hesabınızda 2FA'yı sıfırlayabilir (kimlik doğrulamadan sonra).

## Oturum Sürekli Kapanıyor

Oturum süresi şirket ayarına göre belirlenir, varsayılan 8 saattir. Tarayıcı sekmesini kapatırsanız kalır ama 8 saat sonra otomatik logout. Sürekli kapanma yaşıyorsanız:

- **Çoklu cihaz:** Aynı hesabı 2-3 cihazdan açtıysanız bir tanesi diğerini kapayabilir (politika ayarına göre).
- **Cookie problemi:** Tarayıcı çerezlerini temizleyin veya başka tarayıcıda deneyin.
- **VPN/proxy:** IP adresiniz sürekli değişiyorsa güvenlik politikası kapatabilir, ADMIN'e haber verin.

## Çalışan Ayrıldı, Hesabı Ne Olur

Hesabı **silmeyin, deaktive edin**. Personnel → Kullanıcı → "Deaktive Et" — kullanıcı giriş yapamaz ama tüm geçmiş veri (yaptığı WO'lar, kayıtlar, atıflar) korunur. Sonradan geri açılabilir.

Silme sadece test hesapları veya KVKK silme talepleri için kullanılır. Silinen hesabın atıfları "Ayrılan Personel" placeholder'ına bağlanır.

---

```yaml
slug: troubleshoot-performance
title: Performans Sorunları
part: TROUBLESHOOTING
version: 4.0.0
```

# 39. Performans Sorunları

## Sayfa Yavaş Yükleniyor

Birkaç olası sebep:

1. **Internet bağlantısı:** speed test yapın. <5 Mbps yavaş olur.
2. **Tarayıcı:** Eski Chrome/Firefox/Safari'nin cache problemleri olabilir. Hard refresh (Ctrl+Shift+R) deneyin.
3. **Aşırı veri filtre:** "Tüm WO'lar son 5 yıl" gibi büyük sorgu yavaş çalışır. Filtre dahil daha küçük dönem (son 90 gün) seçin.
4. **Çoklu sekme:** 10+ Neryth sekmesi açık olması performansı düşürür, 2-3'e indirin.

Sorun devam ederse Settings → Yardım → "Performans bildir" tuşuyla browser console log + tarayıcı bilgisi otomatik destek ekibine gider.

## Dashboard Donuyor

Pano widget'ları çok ağırsa donabilir. Çözüm:

- Dashboard → Düzenle → ihtiyaç duymadığınız widget'ları kaldırın.
- "Tüm tesisler" görünümü yerine spesifik tesise odaklanın.
- Trend grafikleri 12 ay yerine 3 ay aralığa daraltın.

## Mobil Uygulama Yavaş

- Eski cihazlarda (5+ yıl) genel olarak yavaşlık beklenir.
- Pil tasarrufu modu kapanıp açılınca düzelir.
- Uygulama güncel mi? App Store/Play Store'dan kontrol edin.
- Çok fotoğraf/dosya birikmiş olabilir, Settings → Çevrimdışı Veri → Temizle.

## Rapor Çıkmıyor

Büyük raporlar (10+ MB) arka planda hazırlanır, e-posta ile bildirim gelir. Rapor 5 dakikadan uzun sürerse hata alır — bu durumda filtreyi daraltın veya CSV/Excel formatına geçin (PDF rendering daha yavaştır).

---

```yaml
slug: troubleshoot-ai-assistant
title: AI Asistan Sorunları
part: TROUBLESHOOTING
version: 4.0.0
```

# 40. AI Asistan Sorunları

## Asistan Cevap Vermiyor

Sırasıyla kontrol edin:

1. **Internet bağlantısı:** Sağ alt köşede "bağlantı" göstergesi yeşil mi?
2. **Asistan tipi:** Soruyu cevaplayacak doğru asistan seçili mi (Help / Manual / Maintenance)?
3. **Manuel yüklemesi tamam mı:** Manual asistanı kullanıyorsanız Manuals sayfasında doküman "Hazır" durumunda mı? "İşleniyor"sa bekleyin.
4. **Sunucu durumu:** Settings → Yardım → "Sistem Durumu" sayfasında AI servisi yeşil mi?

Hâlâ cevap vermiyorsa sohbet sıfırla: yeni sohbet açın, soruyu farklı kelimelerle sorun.

## Asistan Yanlış Cevap Veriyor

Olası nedenler:

- **Belirsiz soru:** Asistan en yakın sonuca yanıt verir. Daha spesifik sorun.
- **Eski manuel:** Yüklediğiniz manuel eski versiyon olabilir, güncellemeyi yükleyin.
- **Kapsam dışı:** Manuelinizde hiç bilgi yoksa sistem fallback'inden cevap veren asistan genel bilgi verir; size özel cevap için manuelin yüklenmesi gerekir.
- **Source kontrol:** Cevabın yanındaki kaynak rozetine tıklayın — hangi chunk'tan geldi? Yanlış chunk seçilmişse feedback verin (👎), sistem öğrenir.

## "Bilgi Bulamadım" Cevabı

Asistan bilmediği konularda bilinçli olarak "bilgi yok" der, uydurmaz. Çözüm:

1. Konuyla ilgili manueliniz var mı? Yüklediniz mi?
2. Manuel yüklendikten sonra "İşleniyor" tamamlandı mı?
3. Soru çok niş mi? Genel terimlerle yeniden sorun.
4. Şirket içi standart prosedür değilse manuel yerine sistem kılavuzundan cevap gelir, o seviyede bilgi varsa.

Hâlâ cevap yoksa muhtemelen henüz bilgi yok — manueli yükleyin, eğitim notu ekleyin, asistan öğrensin.

## Asistan Yanlış Dilde Cevap Veriyor

Asistan kullanıcının arayüz diline göre cevap verir. Yanlış dilde geliyorsa:

- Sağ üst dil seçicisinden Türkçe seçili mi kontrol edin.
- Yeni sohbet açın (eski sohbet eski dilde başlamış olabilir).
- Soru içinde dil belirtin: "Bu soruya Türkçe cevap ver".

## Cevap Çok Uzun / Çok Kısa

"Daha kısa cevap ver", "Detaylı açıkla", "Sadece adımları listele" gibi yönergelerle kontrol edin. Asistan bunlara uyum sağlar.

---

```yaml
slug: troubleshoot-notifications
title: Bildirim Sorunları
part: TROUBLESHOOTING
version: 4.0.0
```

# 41. Bildirim Sorunları

## E-posta Gelmiyor

Sırayla kontrol edin:

1. **Spam/junk klasörü:** Çoğunlukla orada.
2. **Bildirim tercihleri:** Settings → Bildirimler → ilgili tip e-posta kanalında açık mı?
3. **E-posta adresi:** Profilinizde doğru e-posta var mı?
4. **Şirket filtresi:** IT departmanına Neryth gönderilerini izin listeye almasını söyleyin (`noreply@neryth.com`, `notify@neryth.com`).
5. **Throttling:** Aynı tip 5 dakika içinde 3+ tetiklendiyse özetlenir, anında gelmeyebilir.

Hâlâ sorun varsa Settings → Yardım üzerinden test bildirimi gönderin, gelmeyen kanal tespit edilsin.

## Çift Bildirim Geliyor

Olası neden:

- Birden fazla bildirim kuralı aynı olaya tetiklenmiş.
- Bir kuralda hem in-app hem e-posta hem SMS işaretliyse hepsi gelir.
- Spam filtresinin "tekrar yolla" kuralı.

Kontrol: Settings → Bildirim Politikası → ilgili tip için aktif kurallar listesi.

## Push Bildirim Gelmiyor (Mobil)

iOS/Android uygulama bildirimleri:

- Telefon ayarlarında Neryth'e bildirim izni verildi mi?
- Uygulama içinde "rahatsız etme" modu kapalı mı?
- Uygulama eski sürümse güncelleyin.
- Uygulamayı kapatıp tekrar açın, çoğunlukla bağlantı tazelenir.

## Yanlış Kişiye Bildirim Gidiyor

WO atama bildiriminin yanlış kişiye gittiğini fark ettiniz:

- WO'da gerçekten doğru kişi atanmış mı? Audit log'a bakın.
- Atama kuralı (otomatik) yanlış konfigüre olmuş olabilir.
- Eski çalışan deaktive edilmemiş, hâlâ aktif rolde olabilir.

Personnel → Liste → eski/yanlış aktif kullanıcıları temizleyin.

---

```yaml
slug: troubleshoot-data
title: Veri Import/Export ve CSV Sorunları
part: TROUBLESHOOTING
version: 4.0.0
```

# 42. Veri Import/Export

## CSV Import Hata Veriyor

CSV'lerin yaygın sorunları:

1. **Encoding:** UTF-8 (BOM'suz) olmalı. Excel'den export ettiğinizde CSV UTF-8 BOM ekler — Notepad++ ile encoding değiştirin.
2. **Sütun başlıkları:** Şablondaki tam adlarla eşleşmeli, küçük/büyük harf duyarlı.
3. **Tarih formatı:** ISO 8601 (`YYYY-MM-DD`) önerilir, lokal format hata verebilir.
4. **Boş satırlar:** Dosya sonunda gizli boş satırlar import'u patlatır.
5. **Özel karakterler:** Türkçe karakterler için UTF-8 zorunlu.

Import sırasında hata satırı belirtilir. İlk başarısız satırı düzeltip yeniden deneyin — bazen sadece 1-2 satır hatalı, gerisi geçer.

## Excel Export Doğru Görünmüyor

Sayı/tarih biçimleri Excel'de bölgesel ayarlara göre değişir. Türkiye Excel'inde virgül ondalık, nokta binlik ayraç. Ülkeniz farklı ise Settings → Yerelleştirme → Excel format kuralları seçin.

## Büyük Veri Setleri

50000+ satır export çok yavaşsa filtreyi daraltın. Bir seferde tüm tarihsel veri yerine yıl yıl alın. Programatik kullanım için API tercih edin (sayfalı, hızlı).

## API Anahtarı Çalışmıyor

API kullanırken 401 alıyorsanız:

- Anahtar doğru kopyalandı mı? Boşluk veya satır sonu var mı?
- Anahtarın yetkisi (rol kapsamı) yeterli mi? READONLY anahtar yazma yapamaz.
- Rate limit aşıldı mı? Settings → API → Kullanım grafiği.
- Anahtar süresi dolmuş veya iptal edilmiş olabilir.

Yeni anahtar üretip test edin.

---

```yaml
slug: common-errors
title: Sık Görülen Hata Mesajları
part: TROUBLESHOOTING
version: 4.0.0
```

# 43. Yaygın Hata Mesajları

## "401 Unauthorized"

Oturumunuz süresi dolmuş veya yetkiniz yok. Çıkış yapıp tekrar giriş yapın. Hâlâ sürerse:

- Hesabınız deaktive edilmiş olabilir, ADMIN'e sorun.
- API anahtarı geçersiz (eğer API kullanıyorsanız).
- 2FA gerekli ama atlanmış.

## "403 Forbidden"

Erişim hakkınız yok bu kaynağa. Olası sebepler:

- Rolünüz bu eylemi izinleyemez (örneğin TECHNICIAN PM düzenlemeye çalışıyor).
- Tesis erişiminiz yok (başka tesisin verisi).
- REQUESTER maliyet bilgisi görmeye çalışıyor.

İhtiyaç duyuyorsanız ADMIN'iniz rolünüzü güncelleyebilir.

## "404 Not Found"

Aradığınız kayıt yok veya silinmiş. Ya da URL'i yanlış kopyaladınız. Ana menüden geri başlayın.

## "500 Internal Server Error"

Sunucu tarafında sorun. Birkaç saniye bekleyip tekrar deneyin. Sürekli görünüyorsa Settings → Yardım → "Hata Bildir" — destek ekibi inceler. 

## "502 Bad Gateway"

Backend kısa süreli erişilemez (deploy, restart, network sorunu). 1-2 dakika beklenir, çoğu zaman kendisini düzeltir. Sürerse status sayfasını kontrol edin.

## "Network Error" / "Bağlantı Yok"

Internet bağlantınız koptu. Tarayıcının "online" durumuna bakın. WiFi/4G test edin. VPN/firewall'larda Neryth domain'i (app.neryth.com) erişilebilir mi?

## "Geçersiz Veri"

Form alanı doğru biçimde değil — tarih, e-posta, sayı format hatası. Form alanı kırmızı dönmüş alanı bulup düzeltin.

## "Stok Yetersiz"

WO'da harcamak istediğiniz parça miktarı stoktan fazla. Stok güncel değilse fiziksel kontrol edin, sayım düzeltmesi yapın. Veya başka tedarikçi/depo kullanın.

## "Sertifika Sona Ermiş"

Bir işin sertifika gerektirdiği bir teknisyene yapılması istendi ama sertifikası bitmiş. Yenilemeyi başlatın veya başka teknisyene atayın.

---

# Bitiş Notları

Bu kılavuz Neryth v4.0.0 (3 Mayıs 2026) seviyesinde hazırlanmıştır. Sürüm güncellemelerinde yeniden derlenir, asistanın bilgi tabanı güncel kalır.

Sorularınız için: `https://app.neryth.com` üzerinden AI asistana sorun, ya da `support@neryth.com` adresinden destek ekibine ulaşın.

Türkçe master içerik. EN/ES/ZH/DE/RU çevirileri otomatik translation pipeline ile üretilir.
